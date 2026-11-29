import fs from "fs-extra";
import BodyParser from "body-parser";
import Compression from "compression";
import CookieParser from "cookie-parser";
import cors, { type CorsOptions, type CorsOptionsDelegate } from "cors";
import crypto from "node:crypto";
import Express, { type NextFunction, type Request, type Response } from "express";
import helmet, { type HelmetOptions } from "helmet";
import * as Http from "node:http";
import { createProxyMiddleware, type Options as ProxyOptions } from "http-proxy-middleware";
import * as net from "node:net";
import { internalIpV6, internalIpV4 } from "internal-ip";
import path from "node:path";
import ServeStatic from "serve-static";
import { URL } from "node:url";
import { getPort, getPublicPath } from "./utils/getConfig.js";
import getLogger from "./utils/logger.js";
import checkPositivePath from "./utils/checkPositivePath.js";

declare const IS_DEBUG_MODE: boolean;
declare const DEV_PROXY_CONFIG;
declare const DEV_STATIC_HR_SERVE: boolean;

const protocalPortMap = {
    "ftp:": 21,
    "http:": 80,
    "https:": 443,
    "ws:": 80,
    "wss:": 443,
};

const SENSITIVE_QUERY_KEYS = [
    "token",
    "access_token",
    "refresh_token",
    "id_token",
    "password",
    "passwd",
    "pwd",
    "secret",
    "client_secret",
    "apikey",
    "api_key",
    "api-key",
    "authorization",
    "auth",
    "session",
    "sessionid",
    "session_id",
    "cookie",
    "sig",
    "signature",
    "sign",
    "code",
    "key",
];

/**
 * Replace the value of sensitive query parameters before logging a URL.
 * Access logs are collected/exported far more widely than application logs.
 */
export function redactUrl(url: string): string {
    if (!url || url.indexOf("?") === -1) {
        return url || "";
    }
    const [pathname, query] = url.split("?", 2);
    const redacted = query.split("&").map((pair) => {
        const [rawKey, rawValue] = pair.split("=", 2);
        let key = rawKey;
        try {
            key = decodeURIComponent(rawKey);
        } catch {
            key = rawKey;
        }
        if (rawValue === undefined) {
            return rawKey;
        }
        return SENSITIVE_QUERY_KEYS.includes(key.toLowerCase())
            ? `${rawKey}=***`
            : `${rawKey}=${rawValue}`;
    });
    return `${pathname}?${redacted.join("&")}`;
}

// if (IS_DEBUG_MODE) {
//     (await import("source-map-support")).install();
// }

interface IBodyParserOption {
    raw?: boolean | BodyParser.Options;
    json?: boolean | BodyParser.OptionsJson;
    text?: boolean | BodyParser.OptionsText;
    urlencoded?: boolean | BodyParser.OptionsUrlencoded;
}
interface IStaticOption {
    path: string[];
    directory: string;
    staticOption?: ServeStatic.ServeStaticOptions;
    isInternal?: true;
}
interface IServerProxyRouter {
    [path: string]: string;
}

interface IProxyConfig extends ProxyOptions {
    changeOriginReferer?: boolean;
}

interface IServerProxyOption {
    path: string;
    config: IProxyConfig
}

interface ISingleRouteCorsOption {
    path: string;
    corsOptions: CorsOptions | CorsOptionsDelegate;
}

interface IServerAssetsOption {
    /** URL mount, default "/_mizar/remotes". */
    path?: string;
    /** Directory on disk, default "./server/remotes". */
    directory?: string;
    staticOption?: ServeStatic.ServeStaticOptions;
}

interface IWebServerOption {
    notSSR?: boolean;
    access?: any;
    compress?: boolean;
    cookieParser?: boolean;
    bodyParser?: boolean | IBodyParserOption;
    headers?: string;
    hostname?: "local-ip" | "local-ipv4" | "local-ipv6";
    port?: number;
    proxy?: string | IServerProxyRouter | IServerProxyOption[];
    middleware?: any;
    static?: IStaticOption[];
    /** Terminal 404 body: HTML string or a per-request renderer. */
    notFound?: string | ((req: Request) => string);
    /** Server-to-server remote assets, never part of the CDN-synced directory. */
    serverAssets?: IServerAssetsOption;
    secureHeaderOptions?: HelmetOptions | false;
    corsOptions?: CorsOptions | CorsOptionsDelegate | ISingleRouteCorsOption[];
    onServerClosed?: () => void;
    onListening?: (server: net.Server) => void;
}

const logger = getLogger();
// const log = getLogger("server/index");

const log = logger.getLogger("server/index");

class WebServer {
    private state = false;
    private options: any;
    private routers: (Express.RequestHandler | Express.ErrorRequestHandler)[] = [];
    /** Extra CSP origins contributed by runtime remotes. */
    private cspSources = {
        script: [] as string[],
        style: [] as string[],
        connect: [] as string[],
        font: [] as string[],
    };

    protected name = "WebServer";

    public server!: net.Server;
    public app!: Express.Express;

    constructor(options?: IWebServerOption) {
        const defaultPort = getPort();
        if ((!options || !options.port) && !defaultPort) {
            throw new Error("no port specified");
        }
        const defautlOptions: IWebServerOption = {
            notSSR: false,
            port: getPort(),
            bodyParser: true,
            cookieParser: true,
        };
        this.options = {
            ...defautlOptions,
            ...options,
        };
        this.setupApp();
        this.app.locals.mizarNotFound = this.options.notFound;
        this.setHealthCheck();
        this.errorEventHandler();
        this.createServer();
    }

    /**
     * Allow runtime remotes to extend script/style/connect/font CSP sources
     * without hand-maintaining every remote origin in the project config.
     */
    /** Used by bootstrap: WebServer({ notSSR: true }) enables request override. */
    public isNotSSROptionEnabled(): boolean {
        return !!(this.options && this.options.notSSR);
    }

    public addCspSources(sources?: Partial<typeof this.cspSources>): this {
        if (!sources) {
            return this;
        }
        for (const key of Object.keys(this.cspSources) as Array<keyof typeof this.cspSources>) {
            const values = sources[key] || [];
            for (const value of values) {
                if (value && !this.cspSources[key].includes(value)) {
                    this.cspSources[key].push(value);
                }
            }
        }
        return this;
    }

    private checkServerStarted(): boolean {
        if (this.state) {
            log.warn("server started, can not bootstrap or set router");
        }
        return this.state;
    }

    private setupApp() {
        this.app = Express();
    }

    private createServer() {
        // if (this.options.https) {
        // TODO: support https

        // if (this.options.http2) {
        //     // TODO: support http2
        //     this.server = require('spdy').createServer(
        //         {
        //             ...this.options.https,
        //             spdy: {
        //                 protocols: ['h2', 'http/1.1'],
        //             },
        //         },
        //         this.app
        //     );
        // } else {
        //     this.server = https.createServer(this.options.https, this.app);
        // }
        // } else {
        this.server = Http.createServer(this.app);
        // }
        this.server.on("error", (e: any) => {
            let emsg = "server start error: " + e.message;
            if (e.code === 'EADDRINUSE') {
                emsg = `server cannot start, address in use: ${this.options.hostname || '127.0.0.1'}:${this.options.port}`;
                console.error(emsg);
            }
            log.error(emsg);
            this.close();
            throw new Error(emsg);
        });
        this.server.on("listening", () => {
            this.state = true;
            console.log("server start successful, listening at port: " + this.options.port);
            if (typeof this.options.onListening === "function") {
                this.options.onListening(this.server);
            }
        });
    }

    private getInteralStatic(staticOption = {}) {
        let staticRootPath = getPublicPath();
        let no_end_slash = staticRootPath.replace(/\/$/, "");
        let directory = path.resolve(staticRootPath.replace(/^\//, ""));
        log.info("setStatic recieve staticRootPath: ", staticRootPath);

        if (!DEV_STATIC_HR_SERVE) {
            log.info("static path : ", no_end_slash);
            log.info("static directory : ", directory);
            return {
                path: [no_end_slash],
                directory,
                staticOption,
            };
        } else {
            staticRootPath += "federate";
            directory = path.resolve(staticRootPath.replace(/^\//, ""));
            log.info("static path : ", staticRootPath);
            log.info("static directory : ", directory);
            if (fs.existsSync(directory)) {
                return {
                    path: [staticRootPath],
                    directory,
                    staticOption,
                };
            }
            return null;
        }
    }

    /**
     * 处理退出时的事件
     */
    private setCloseHandle() {
        process.once("SIGINT", () => {
            this.close();
        });
    }

    private setHealthCheck() {
        this.app.get("/status", (req, res) => {
            // 监控程序通过访问 /status https的状态码为200来判断服务是否健康
            res.send("OK");
        });
    }

    /**
     * 异常事件注册
     */
    private errorEventHandler() {
        process.on("uncaughtException", (error) => {
            log.error(this.name, "errorEventHandler",
                "UNCAUGHT_EXCEPTION", "!!!未处理的严重异常.被process.uncaughtException捕获!!!", error);
        });
    }

    private async listen(port, hostname?: string) {
        return new Promise((resolve, reject) => {
            (async () => {
                try {
                    if (hostname === "local-ip") {
                        hostname = await internalIpV4() || await internalIpV6() || "0.0.0.0";
                    } else if (hostname === "local-ipv4") {
                        hostname = await internalIpV4() || "0.0.0.0";
                    } else if (hostname === 'local-ipv6') {
                        hostname = await internalIpV6() || '::';
                    }
                    this.server.listen({
                        port: port,
                        host: hostname,
                    });
                    resolve("");
                } catch (e) {
                    reject(e);
                }
            })();
        });
    }

    private setRouter() {
        if (this.routers) {
            this.routers.forEach(router => this.app.use(router));
        }
    }

    /**
     * 中间件配置
     * 注意：执行顺序对应用的影响
     */
    private setMiddleware() {
        const features = {
            notSSR: () => {
                this.setNotSSRQueryFeature();
            },
            helmet: () => {
                this.setupHelmetFeature();
            },
            cors: () => {
                this.setupCorsFeature();
            },
            access: () => {
                this.setupAccessFeature();
            },
            compress: () => {
                if (this.options.compress) {
                    this.setupCompressFeature()
                }
            },
            cookieParser: () => {
                if (this.options.cookieParser) {
                    this.setupCookieParserFeature();
                }
            },
            bodyParser: () => {
                if (this.options.bodyParser) {
                    this.setupBodyParserFeature();
                }
            },
            proxy: () => {
                if (this.options.proxy) {
                    this.setupProxyFeature();
                }
            },
            static: () => {
                this.setupStaticFeature();
            },
            serverAssets: () => {
                this.setupServerAssetsFeature();
            },
            middleware: () => {
                if (this.options.middleware) {
                    this.setupMiddleware();
                }
            },
            headers: () => {
                if (this.options.headers) {
                    this.setupHeadersFeature();
                }
            },
        };

        const runnableFeatures: string[] = [];

        runnableFeatures.push("access");

        if (this.options.compress) {
            runnableFeatures.push("compress");
        }

        if (this.options.headers) {
            runnableFeatures.push("headers");
        }

        if (this.options.cookieParser) {
            runnableFeatures.push("cookieParser");
        }

        if (this.options.proxy) {
            runnableFeatures.push("proxy");
        }

        if (this.options.bodyParser) {
            runnableFeatures.push("bodyParser");
        }

        if (this.options.secureHeaderOptions !== false) {
            runnableFeatures.push("helmet");
        }

        runnableFeatures.push("static");
        runnableFeatures.push("serverAssets");

        if (this.options.middleware) {
            runnableFeatures.push("middleware");
        }

        if (this.options.corsOptions) {
            runnableFeatures.push("cors");
        }

        // if (this.options.historyApiFallback) {
        //     runnableFeatures.push('historyApiFallback', 'middleware');
        //     if (this.options.static) {
        //         runnableFeatures.push('static');
        //     }
        // }

        // if (this.options.static) {
        //     runnableFeatures.push('staticServeIndex', 'staticWatch');
        // }

        if (this.options.notSSR) {
            runnableFeatures.push("notSSR");
        }

        runnableFeatures.forEach((feature) => {
            features[feature]();
        });
    }

    private setNotSSRQueryFeature() {
        this.app.use((req: Request, res: Response, next: NextFunction) => {
            req.query._notssr = "1";
            next();
        });
    }

    private setupAccessFeature() {
        if (this.options.access) {
            this.app.use(this.options.access);
        } else {
            // The stock connectLogger writes the raw URL, which leaks tokens that
            // travel in the query string. Log a redacted copy instead (N16).
            const httpLogger = logger.getLogger("http");
            this.app.use((req: Request, res: Response, next: NextFunction) => {
                const startedAt = Date.now();
                res.on("finish", () => {
                    httpLogger.info([
                        res.statusCode,
                        req.method,
                        redactUrl(req.originalUrl || req.url),
                        `${Date.now() - startedAt}ms`,
                        req.ip,
                    ].join(" "));
                });
                next();
            });
        }
    }

    private setupMiddleware() {
        const mws = Object.prototype.toString.call(this.options.middleware) === "[object Array]"
            ? this.options.middleware : [this.options.middleware];
        mws.forEach(mw => {
            this.app.use(mw);
        });
    }

    private setupCorsFeature() {
        if (Array.isArray(this.options.corsOptions)) {
            this.options.corsOptions.forEach((config: ISingleRouteCorsOption) => {
                this.app.use(config.path, cors(config.corsOptions));
            });
        } else {
            this.app.use(cors(this.options.corsOptions));
        }
    }

    private setupHelmetFeature() {
        const existingDirectives: any = this.options?.secureHeaderOptions?.contentSecurityPolicy?.directives || {};
        const mergedDirectives: any = { ...existingDirectives };
        const appendSources = (directive: string, extras: string[]) => {
            const additions = (extras || []).filter(Boolean);
            if (additions.length === 0) {
                return;
            }
            const existing = mergedDirectives[directive];
            const base = Array.isArray(existing)
                ? existing
                : (typeof existing === "string" ? [existing] : ["'self'"]);
            mergedDirectives[directive] = Array.from(new Set([...base, ...additions]));
        };
        // Runtime remotes extend the policy without the project hand-listing
        // every remote origin in secureHeaderOptions.
        appendSources("styleSrc", this.cspSources.style);
        appendSources("connectSrc", this.cspSources.connect);
        appendSources("fontSrc", this.cspSources.font);
        appendSources("imgSrc", this.cspSources.style);

        // All response nonces are created once, before helmet evaluates its
        // directives. The same script nonce is also a style nonce, so a
        // framework-generated <style> (root font size) can be CSP-safe without
        // enabling unsafe-inline.
        this.app.use((req, res, next) => {
            res.locals.fsResponsiveNonce = crypto.randomBytes(16).toString("base64");
            res.locals.csDataNonce = crypto.randomBytes(16).toString("base64");
            next();
        });

        const styleSources = Array.isArray(mergedDirectives.styleSrc)
            ? mergedDirectives.styleSrc
            : (mergedDirectives.styleSrc ? [mergedDirectives.styleSrc] : ["'self'"]);
        const options = {
            ...this.options?.secureHeaderOptions,
            contentSecurityPolicy: {
                ...this.options.secureHeaderOptions?.contentSecurityPolicy,
                directives: {
                    ...mergedDirectives,
                    scriptSrc: [
                        "'self'",
                        (req, res) => `'nonce-${res.locals.fsResponsiveNonce}'`,
                        (req, res) => `'nonce-${res.locals.csDataNonce}'`,
                    ].concat(existingDirectives?.scriptSrc || [], this.cspSources.script),
                    styleSrc: [
                        (req, res) => `'nonce-${res.locals.fsResponsiveNonce}'`,
                        ...styleSources,
                    ],
                },
            }
        };
        this.app.use(helmet(options));
    }

    private setupCompressFeature() {
        this.app.use(Compression({
            filter: (req, res) => {
                // Streaming responses must not be buffered by gzip.
                if (req.query.__stream === "1" || res.getHeader("X-No-Compress")) {
                    return false;
                }
                return typeof Compression.filter === "function"
                    ? Compression.filter(req, res)
                    : true;
            },
        } as any));
    }

    private setupCookieParserFeature() {
        this.app.use(CookieParser());
    }

    private changeProxyReqReferer(proxyReq: Http.ClientRequest, req: Express.Request, res: Express.Response) {
        const ref = req.get("Referer");
        if (ref) {
            const refererURL = new URL(req.header("Referer") as string);
            const hostStr = proxyReq.getHeader("Host") as string;
            refererURL.host = hostStr;
            if (hostStr.indexOf(":") === -1) {
                refererURL.port = protocalPortMap[refererURL.protocol];
            }
            proxyReq.setHeader("Referer", refererURL.href);
        }
    }

    private getProxyMW(config: IProxyConfig) {
        const opt: IProxyConfig = {
            changeOrigin: true,
            changeOriginReferer: true,
            pathRewrite: {
                "^/proxy": "",
            },
            on: {
                // http-proxy-middleware v4 types widen `res` to ServerResponse | Socket.
                error: (err, req, res: any, target) => {
                    res.writeHead(500, {
                        "Content-Type": "text/plain",
                    });
                    res.end("proxy request error: " + err.message);
                },
            },
            ...config,
        };
        // changeOriginReferer为true的前提必须是changeOrigin为true
        if (opt.changeOrigin === false) {
            opt.changeOriginReferer = false;
        }
        if (opt.changeOriginReferer !== false) {
            opt.on!.proxyReq = this.changeProxyReqReferer as any;
        }
        return createProxyMiddleware(opt as any);
    }

    private setupProxyFeature() {
        const proxyConfig = this.options.proxy;
        if (typeof proxyConfig === "string") {
            this.app.use("/proxy", this.getProxyMW({
                target: proxyConfig,
            }));
        } else if (Array.isArray(proxyConfig)) {
            proxyConfig.forEach((proxy: IServerProxyOption) => {
                this.app.use("/proxy" + proxy.path, this.getProxyMW({
                    pathRewrite: undefined,
                    ...proxy.config,
                }));
            });
        } else if (proxyConfig) {
            this.app.use("/proxy", this.getProxyMW({
                router: proxyConfig as IServerProxyRouter,
            }));
        }
    }

    private setupBodyParserFeature() {
        const bodyParserOpt = {
            limit: 10 * 1024 * 1024,
        };
        let rawOpt = {
            ...bodyParserOpt,
        };
        let jsonOpt = {
            ...bodyParserOpt,
        };
        let textOpt = {
            ...bodyParserOpt,
        };
        let urlencodedOpt = {
            ...bodyParserOpt,
            extended: true,
        };
        if (Object.prototype.toString.call(this.options.bodyParser) === "[object Object]") {
            if (Object.prototype.toString.call(this.options.bodyParser.raw) === "[object Object]") {
                rawOpt = this.options.bodyParser.raw;
            }
            if (Object.prototype.toString.call(this.options.bodyParser.json) === "[object Object]") {
                jsonOpt = this.options.bodyParser.json;
            }
            if (Object.prototype.toString.call(this.options.bodyParser.text) === "[object Object]") {
                textOpt = this.options.bodyParser.text;
            }
            if (Object.prototype.toString.call(this.options.bodyParser.urlencoded) === "[object Object]") {
                urlencodedOpt = this.options.bodyParser.urlencoded;
            }
        }
        if (this.options.bodyParser === true) {
            this.app.use(Express.raw(rawOpt));
            this.app.use(Express.json(jsonOpt));
            this.app.use(Express.text(textOpt));
            this.app.use(Express.urlencoded(urlencodedOpt));
        } else {
            if (this.options.bodyParser.raw) {
                this.app.use(Express.raw(rawOpt));
            }
            if (this.options.bodyParser.json) {
                this.app.use(Express.json(jsonOpt));
            }
            if (this.options.bodyParser.text) {
                this.app.use(Express.text(textOpt));
            }
            if (this.options.bodyParser.urlencoded) {
                this.app.use(Express.urlencoded(urlencodedOpt));
            }
        }
    }

    private setupHeadersFeature() {
        this.app.all('*', this.setContentHeaders.bind(this));
    }

    private setContentHeaders(req, res, next) {
        for (const name in this.options.headers) {
            res.setHeader(name, this.options.headers[name]);
        }
        next();
    }

    private setupStaticFeature() {
        if (Object.prototype.toString.call(this.options.static) !== "[object Array]") {
            this.options.static = [];
        }
        const internalStatic = this.options.static[0];
        let staticOption = {};
        if (internalStatic && internalStatic.staticOption && internalStatic.isInternal) {
            staticOption = internalStatic.staticOption;
        }
        const clientStatic = this.getInteralStatic(staticOption);
        if (clientStatic) {
            this.options.static.splice(0, 0, clientStatic);
        }
        this.options.static.forEach(staticOption => {
            staticOption.path.forEach(path => {
                if (!checkPositivePath(path)) {
                    const handler = Express.static(staticOption.directory, staticOption.staticOption);
                    this.app.use(
                        path,
                        (req, res, next) => {
                            handler(req, res, next);
                        }
                    );
                }
            });
        });
    }

    /**
     * Server-to-server assets (remote server bundles + manifests).
     *
     * These must NOT live under the CDN-synced client directory: they contain
     * server code and are fetched by another Node process, not by a browser.
     * The mount is explicit, cross-origin friendly, and never cached by shared
     * proxies.
     */
    private setupServerAssetsFeature() {
        const option: IServerAssetsOption = this.options.serverAssets || {};
        const mountPath = option.path || "/_mizar/remotes";
        const directory = path.resolve(option.directory || "./server/remotes");
        if (!fs.existsSync(directory)) {
            log.debug("server assets directory not found, skip mount", directory);
            return;
        }
        log.info("server assets", mountPath, "->", directory);
        this.app.use(
            mountPath,
            (req: Request, res: Response, next: NextFunction) => {
                res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
                res.setHeader("Access-Control-Allow-Origin", "*");
                res.setHeader("Cache-Control", "no-cache");
                next();
            },
            Express.static(directory, option.staticOption),
        );
    }

    // private setupStaticServeIndexFeature() {
    //     this.options.static.forEach((staticOption) => {
    //         staticOption.publicPath.forEach((publicPath) => {
    //             if (staticOption.serveIndex) {
    //                 this.app.use(publicPath, (req, res, next) => {
    //                     // serve-index doesn't fallthrough non-get/head request to next middleware
    //                     if (req.method !== 'GET' && req.method !== 'HEAD') {
    //                         return next();
    //                     }

    //                     serveIndex(staticOption.directory, staticOption.serveIndex)(
    //                         req,
    //                         res,
    //                         next
    //                     );
    //                 });
    //             }
    //         });
    //     });
    // }

    private ready() {
        if (IS_DEBUG_MODE) {
            const proxConfig = DEV_PROXY_CONFIG;
            if (proxConfig && Array.isArray(proxConfig)) {
                proxConfig.forEach((proxy: IServerProxyOption) => {
                    this.app.use(
                        proxy.path,
                        this.getProxyMW({
                            pathRewrite: undefined,
                            pathFilter: (path) => {
                                return !path.match("^/federate/");
                            },
                            ...proxy.config,
                        })
                    );
                });
            }
        }
        this.setMiddleware();
        this.setRouter();
    }

    /**
     * 启动Web服务器
     */
    public async bootstrapAsync() {
        if (!this.checkServerStarted()) {
            await this.bootstrapAsyncBefore();
            this.ready();
            this.setCloseHandle();
            await this.listen(this.options.port, this.options.hostname);
            log.info(this.name, "bootstrapAsync", "port", this.options.port);
        }
        return this;
    }

    /**
     * 挂载该Web服务器的router点
     * @param router
     */
    public useRouter(router) {
        if (!this.checkServerStarted()) {
            if (!this.routers) {
                this.routers = [];
            }
            this.routers.push(router);
        }
        return this;
    }

    /**
     * 关闭该web服务器
     */
    public close(cb?: () => void) {
        this.server.close(() => {
            this.state = false;
            log.warn(this.name, "close", "port", this.options.port);
            if (typeof this.options.onServerClosed === "function") {
                this.options.onServerClosed();
            }
            if (typeof cb === "function") {
                cb();
            }
        });
    }

    /**
     * bootstrap before
     */
    protected async bootstrapAsyncBefore() {
        //
    }

    // public setStatic(staticRootPath, staticOption = {}) {
    //     log.info("setStatic recieve staticRootPath: ", staticRootPath);
    //     const path = staticRootPath.replace(/\/$/, "");
    //     const directory = path.resolve(staticRootPath.replace(/^\//, ""));
    //     log.info("static path : ", path);
    //     log.info("static directory : ", directory);
    //     if (Object.prototype.toString.call(this.options.static) !== "[object Array]") {
    //         this.options.static = [];
    //     }
    //     this.options.static.push({
    //         path: [path],
    //         directory: directory,
    //         staticOption,
    //     });
    //     return this;
    // }
}

export default WebServer;
