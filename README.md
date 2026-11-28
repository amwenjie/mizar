# mizar

> React 服务端渲染 / 同构运行时。构建交给配套的 [alcor](../alcor/README.md)。
> 当前版本 **2.1.0**。本文只描述当前代码已有的能力。

mizar 负责：

- SSR / hydration / CSR / 不 hydrate 四种首屏模式；
- 单 SPA、多 SPA、`basePath`、跨 SPA 导航与 404；
- Redux store 的页面作用域、全局作用域、组件自动 reducer 与 `getInitialData`；
- `@loadable/component` 的 SSR/hydration 预加载；
- 运行时加载的远程组件（Module Federation）；
- Express 封装、服务端 API、静态资源、访问日志、安全头；
- 与 alcor 约定的配置读取（`app.json` / `apps.json` / `configure.json`）。

peer 依赖：`react ~18.3`、`react-dom ~18.3`、`react-redux ~9.1`、`react-router-dom ~6.26`、`redux ~5`、`@reduxjs/toolkit ~2.2`、`redux-thunk ~3.1`。

---

## 1. 目录约定

```
-config
  -app.json              # 部署实例：name / port / cdn / assetsPathPrefix
  -apps.json             # 多 SPA 清单（可选）
  -configure.json        # 编译配置（alcor）+ federation 运行时配置（mizar）
-src
  -isomorphic
    -index.ts            # 单 SPA 入口：本级目录每个 .ts/.tsx 都是一个 SPA 入口
    -spa1.ts             # 多 SPA 时每个文件 = 一个 app
    -spa2.ts
    -routers
      -index.tsx         # react-router v6 RouteObject[]
    -pages
      -Home
        -index.tsx       # 页面组件（connect() 包裹）
        -reducer.ts      # alcor 编译期注入
        -initialState.ts
    -common
      -components
      -css
    -public              # 非模块化静态文件（可选）
  -server
    -apis                # 文件路径 = URL 路径
    -index.ts
    -meta.ts
  -standalone            # alcor standalone 产物入口（可选）
-typings
-package.json
-tsconfig.json
```

> `src/isomorphic` **本级目录**的所有 `.ts/.tsx` 文件都是 SPA 入口，文件名即 app 名；子目录（`pages`/`routers`/`common`）不是入口。

---

## 2. 单 SPA 快速开始

### 2.1 配置

`config/app.json`

```json
{
  "name": "my-app",
  "port": 8889,
  "cdn": "/",
  "assetsPathPrefix": "static/"
}
```

`config/configure.json` 至少需要服务端 API 配置（用到 `src/server/apis` 时）：

```json
{
  "serverapi": true
}
```

### 2.2 客户端入口

`src/isomorphic/index.ts`

```ts
import { bootstrap } from "mizar/iso/bootstrap";
import routers from "./routers/index";

bootstrap(routers)();
```

`src/isomorphic/routers/index.tsx`

```tsx
import loadable from "@loadable/component";
import React from "react";
import Home from "../pages/Home/index";
import NotFound from "../pages/NotFound/index";

const AsyncDetail = loadable(() => import("../pages/Detail/index"));

export default [
  { path: "/", element: <Home />, name: "Home" },
  { path: "/detail/:id", element: <AsyncDetail />, name: "Detail" },
  { path: "*", element: <NotFound />, name: "NotFound" },
];
```

### 2.3 页面 + reducer + initialData

`src/isomorphic/pages/Home/index.tsx`

```tsx
import { connect } from "mizar/iso/connect";
import React from "react";

function Home(props) {
  return (
    <div>
      <h1>{props.title}</h1>
      <p>{props.message}</p>
    </div>
  );
}

Home.getInitialData = async (initFetch) => {
  const response = await initFetch({ method: "GET", url: "/api/hello" });
  return { title: "Home", message: response.data.message };
};

export default connect()(Home);
```

`src/isomorphic/pages/Home/reducer.ts`

```ts
import initialState from "./initialState";

export default function homeReducer(state = initialState, action) {
  if (action.type === "homeSetMessage") {
    return { ...state, message: action.data.message };
  }
  return state;
}
```

`src/isomorphic/pages/Home/initialState.ts`

```ts
export default {
  title: "",
  message: "loading...",
};
```

约定：

- 页面必须写在 `.../Xxx/index.tsx`，同目录放 `reducer.ts`；alcor 编译期自动把 reducer 注入 `connect()`。
- 页面 `getInitialData(initFetch, options)` 在服务端渲染前执行；`options` 含 `{ params, query, body }`。
- 服务端 `initFetch` 只接受 `/api/...` 相对路径或 http(s) 绝对地址，并使用当前请求的 cookie。

### 2.4 服务端入口

`src/server/index.ts`

```ts
import WebServer from "mizar/server/index";
import { bootstrap } from "mizar/server/bootstrap";
import routers from "../isomorphic/routers/index";
import meta from "./meta";

(async () => {
  const server = new WebServer({ compress: true });
  await bootstrap(server)(routers, meta);
})();
```

单 SPA 不需要 `apps.json`；内部 app 名为 `"default"`。

### 2.5 服务端 API

`src/server/apis/hello.ts`

```ts
export default function hello(req, res) {
  res.json({ message: "hello" });
}

export function post(req, res) {
  res.json({ received: req.body });
}
```

- 文件路径 = URL，如 `src/server/apis/hello.ts` → `/api/hello`。
- 默认导出处理任意方法；也可以导出 `get` / `post` / `put` / `delete`。

---

## 3. 多 SPA

### 3.1 入口与 apps.json

```
src/isomorphic/spa1.ts
src/isomorphic/spa2.ts
```

`config/apps.json`

```json
{
  "apps": [
    { "name": "spa1" },
    { "name": "spa2", "basePath": "/admin" },
    { "name": "serverOnly", "client": false }
  ]
}
```

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `name` | 必填 | app 名，同时对应 `src/isomorphic/<name>.ts(x)` |
| `basePath` | `"/"` | 可选 URL 前缀；只拼接本 app 路由，不参与“同/跨 SPA”判定 |
| `ssr` | `true` | 是否 SSR |
| `client` | `true` | `false` = server-only，不产出浏览器入口 |
| `cacheControl` | server-only 默认 `private, no-store` | 响应头 |

### 3.2 客户端入口

```ts
import { bootstrap } from "mizar/iso/bootstrap";
import routers from "./routers/index";
import notFound from "./routers/notfound";

bootstrap(routers.concat(notFound), { appId: "spa1" })();
```

`appId` 仅用于调试；真正身份由服务端下发的 `__MIZAR__.app` 决定。

### 3.3 服务端 app 表

```ts
await bootstrap(server)([
  { name: "spa1", router: spa1Router },
  { name: "spa2", router: spa2Router },
  { name: "serverOnly", router: serverOnlyRouter },
], meta);
```

- `apps.json` 提供 `entry/ssr/client/basePath/cacheControl`；
- 页面 URL 全站唯一；启动时会检查不同 app 的完整模式冲突；
- 客户端只认识当前 app 的路由；当前 app 处理不了的 URL 会整页请求服务端；
- 跨 SPA 跳转 = 新 HTML + 新 store。

### 3.4 basePath 与反向代理前缀

```ts
bootstrap(routers, {
  basename: "/myapp", // 反向代理前缀（代理通常会剥掉）
})();
```

- `basename` 是外部前缀；
- app 自身 `basePath` 是应用前缀；
- 两者会组合，不要重复配置。

### 3.5 404

- app 内的 catch-all（`path: "*"` / `notFound: true` / `name: "NotFound"`）由用户路由决定，SSR 时返回 404；
- 没有任何 app 命中时，由框架在页面路由之后自动挂载终端 404；
- `/api` 有独立 404。

---

## 4. 数据与 Redux

### 4.1 页面 vs 组件作用域

| 组件写法 | slice key | 生命周期 |
| --- | --- | --- |
| 页面 `connect()(Page)` | 页面 reducerName，如 `ArticleDetail` | 页面级 |
| 页面内 `connect()(Component)` | `<pageKey>.<componentId>`，如 `ArticleDetail.Counting` | 页面内独立 |
| `connectGlobal()(GlobalCart)` | `__global.<componentId>`，如 `__global.GlobalCart` | 一个 SPA/store 内跨页面保留 |

`pageKey` 来自 `route.name || 完整路由 pattern`，不使用 SPA 名，所以单 SPA 不需要 `apps.json`。

同一个组件在 p1、p2 使用会得到两个 slice；旧页面 slice 保留，返回旧页面时恢复。
同一个页面里同一个组件出现多次共享同一个 page-scoped slice。

### 4.2 `connect`

```ts
import { connect, reduxConnect } from "mizar/iso/connect";

export default connect()(Page);
export default connect()(Page, [ChildA, ChildB]); // 可选：声明子组件参与初始取数
```

- 参数与 react-redux `connect(mapState, mapDispatch, mergeProps, options)` 一致。
- enhancer：`(component, reducer?, reducerName?, subComponents?)`。
- 省略 `reducer/reducerName` 时由 alcor 从同目录 `reducer.ts` 注入。
- 默认 `mapStateToProps`：展开 `state[sliceKey]`。
- 自定义 `mapStateToProps` 可以继续读旧的 `state[reducerName]`：框架提供兼容视图映射到当前 scoped key。
- 组件自己的 `props.dispatch` / `mapDispatchToProps` / thunk 会带本 slice 标记，兄弟组件和旧页面不会响应。页面组件自己的 `props.dispatch` 带 pageKey，保持页面级普通 Redux 语义。
- 页面内非页面组件如果带静态 `getInitialData`，会自行取数（SSR Suspense / CSR effect），不需要在页面 `getInitialData` 里逐个收集。
- 传了 `data` prop 时组件不自动取数（父组件接管）。

### 4.3 `connectGlobal`

```ts
import { connectGlobal } from "mizar/iso/connect";

function GlobalCart(props) {
  return <button onClick={() => props.dispatch({ type: "cartAdd" })}>cart: {props.count}</button>;
}
GlobalCart.getInitialData = async () => ({ count: 0 });
export default connectGlobal()(GlobalCart);
```

- key 为 `__global.<componentId>`；远程组件为 `__global.<owner>.<componentId>`。
- 每个 store 只有一份，客户端页面切换不重置。
- 数据 signature 固定为 global，SSR 每请求一次、浏览器 store 一次，不随 route params/query 变化。
- 组件自己的 dispatch 带 global key；页面 scoped reducer 不响应；页面级 action 仍会到达 global reducer。
- alcor 同样自动注入同目录 `reducer.ts`。
- 跨 SPA 整页跳转会创建新 store，global 状态会重建；需要跨 SPA 保留时使用服务端 session/数据库或 localStorage。

### 4.4 `getInitialData`

页面：

```ts
Page.getInitialData = async (initFetch, options) => ({ title, data });
```

组件：

```ts
Comp.getInitialData = async (initFetch, options) => ({ count: 1 });
```

- `initFetch`：服务端绑定当前请求（cookie / 本地 `/api`），客户端为 axios 实例封装；远程组件由宿主绑定远程 `apiBase`。
- `options`：`params`、`query`、`body`。
- 返回对象会合并到 reducer 初始 state；reducer 自己处理后续 action。
- 同一页面 pattern 下 params/query 变化会触发重新取数；global 组件除外。

### 4.5 store 与页面切换

- 服务端每次请求一个 store；客户端每个 document 一个 store。
- `getInitialData` 只输出实际使用到的数据到 `window.__MIZAR__.state`。
- 页面切换时旧页面 slice 保留；浏览器 **POP（后退/前进）** 回到相同 `pageKey + params + query` 时，页面自己的 `data` 和页面内组件 slice 都恢复，不重新执行页面 `getInitialData`。
- **PUSH / REPLACE** 进入页面（包括点击链接到当前 URL）视为新导航，会重新执行 `getInitialData` 并覆盖页面 data。
- `params` / `query` 变化会重新执行 `getInitialData`；同一个 `pageKey` 下只保留当前 URL 的页面 data，不做多份 URL 快照。
- 页面 data 没有 TTL/自动失效；需要强制刷新时用新的 PUSH 导航，或自行在业务层清空/重新取数。
- 旧页面 slice 不会响应新页面组件的 scoped action；页面级 action 仍是普通 Redux 语义。

---

## 5. 服务端渲染

### 5.1 首屏模式

| 模式 | 触发 |
| --- | --- |
| `hydrate` | 默认 SSR |
| `csr` | `app.ssr === false`，或请求带 `_notssr` |
| `no-hydrate` | `app.client === false`（server-only） |

### 5.2 streaming

- 默认整页缓冲后返回；
- 请求带 `__stream=1` 时使用 `renderToPipeableStream`；
- 有 Suspense 内容时先输出 fallback，再补 chunk；
- 如果页面存在“组件数据 Suspense”（页面内组件/远程组件 `getInitialData`），当前实现会回退为缓冲文档（仍为 chunked），避免浏览器同步 hydration 与服务端 hidden segment 不一致；
- `__streamTimeout=毫秒` 可限制流式响应等待时间。

### 5.3 loadable

```tsx
const AsyncPage = loadable(() => import("../pages/Detail/index"));
```

- 服务端 render 前预加载页面 loadable，保证 `connect()`/reducer 在 store 创建前注册；
- 客户端 `loadableReady()` 后再 hydrate；
- 页面 loadable 的 chunk 由 `loadable-stats.json` 注入。

---

## 6. 远程组件

### 6.1 host 配置

`config/configure.json`

```json
{
  "federation": {
    "name": "hostapp",
    "remotes": {
      "micro_1": {
        "client": "micro_1@http://localhost:8899/static/client/federate/micro_1_remote.js"
      }
    }
  }
}
```

`federation.remotes` 由 mizar 运行时读取；host 构建不会把远程 import 编进客户端。

远程可选字段：

| 字段 | 说明 |
| --- | --- |
| `client` | 浏览器容器地址：`name@url` 或 `url` |
| `serverUrl` | 显式 server bundle 地址 |
| `modules` | 旧式 expose 列表（有 manifest 时以 manifest 为准） |
| `apiBase` | 远程数据 API 的 origin；默认从 client entry 推导 |
| `contractVersion` / `allowedHosts` / `checksum` | 加载校验 |
| `timeout` / `dataTimeout` / `maxDataSize` | 加载 / 取数超时与大小限制 |
| `revalidate` | 后台重校验间隔 |
| `manifest` / `manifestUrl` | manifest 获取开关 / 自定义地址 |

远程构建产物同时带：

- 浏览器：`federate/<entry>.js`、`<entry>.manifest.json`、按 expose 的 CSS；
- 服务端：`dist/server/remotes/<name>/<name>-ssr_server.js`（host 通过 HTTP 加载，不进 CDN 目录）。

### 6.2 页面使用

```tsx
import { RemoteBoundary } from "mizar/iso/components/RemoteBoundary";

<RemoteBoundary
  module="micro_1/counting"
  fallback={<div>remote 暂不可用</div>}
/>
```

| prop | 说明 |
| --- | --- |
| `module` | `remoteName/exposeName` |
| `fallback` | 离线 / 加载失败 / 渲染抛错时展示，ReactNode 或函数 |
| `name` | 诊断用，默认取 module 前缀 |
| 其它 props | 透传给远程组件 |

### 6.3 远程组件的数据与状态

- 远程组件和宿主组件写法完全一样：`connect()` + 同目录 `reducer.ts`。
- `RemoteBoundary` 从组件的 `__mizarMeta` 读取 reducer/id/owner，把远程组件挂到宿主 store：
  - 普通组件：`<pageKey>.<owner>.<componentId>`；
  - `connectGlobal` 组件：`__global.<owner>.<componentId>`。
- 远程组件的 `getInitialData` 在服务端由 host 执行，客户端由 host 的 data fetcher 执行；请求走远程 `apiBase`，cookie 透传。
- 远程组件内部直接 `fetch("/api/...")` 时，alcor 的 Babel 插件会把 URL 解析到远程 origin；宿主页面无需知道。
- 远程组件存在时，页面会自动注入按需 CSS；远程离线时使用页面自己的 fallback。

### 6.4 远程组件的边界

- 远程 expose 顶层组件的状态/数据支持完整；
- 远程 bundle 内**嵌套** connected 子组件如果自带 `getInitialData`，SSR 数据会写入 slice，但 hydration 前的自动挂载只认识 expose 顶层组件；嵌套组合需要额外 boot 元数据（当前框架未覆盖）；
- 远程 copy 内使用 `getStore()` 做 loading、`AppLink`/`useAppNavigate` 时，其模块级状态与宿主不是同一份；跨 bundle 的导航/loading 需要宿主桥接；
- 新版 remote 的 `connect` 依赖宿主的 `react-redux` 同实例；host 需要 2.1+，否则 remote 只能使用旧式 `data` prop 行为。

---

## 7. 导航 API

```tsx
import { AppLink } from "mizar/iso/components/AppLink";

<AppLink to="/detail/1">详情</AppLink>;
```

- 当前 app 能处理的 URL：客户端路由跳转；
- 当前 app 处理不了的 URL：整页请求服务端（跨 SPA / 404）；
- 原生 react-router `Link` / `useNavigate` 仍是纯客户端语义，框架不强制替换。

`bootstrap(..., { navigation: "client" })` 可关闭“未命中即整页请求”的行为，保持纯 SPA。

---

## 8. 服务端 WebServer

```ts
new WebServer({
  port: 8891,
  compress: true,
  bodyParser: true,
  cookieParser: true,
  corsOptions: {},
  middleware: [/* express middleware */],
  proxy: [{ path: "/api", config: { target: "http://..." } }],
  secureHeaderOptions: {/* helmet 配置或 false */},
  notFound: "<html>404</html>",
});
```

常用选项：

| 选项 | 说明 |
| --- | --- |
| `port` / `hostname` | 监听地址 |
| `compress` | gzip；`X-No-Compress` / streaming 时跳过 |
| `bodyParser` / `cookieParser` | 请求解析 |
| `corsOptions` | 全局或按路径 CORS |
| `middleware` | 数组或函数，在路由前执行 |
| `proxy` | `http-proxy-middleware` 配置 |
| `static` | 额外静态目录 |
| `serverAssets` | 远程 server bundle 目录，默认不进 CDN |
| `secureHeaderOptions` | helmet；远程 CSP 来源自动合并 |
| `notFound` | 终端 404 HTML / 函数 |

响应头/安全：

- server-only app 自动 `Cache-Control: private, no-store` + `X-Robots-Tag: noindex`；
- CSP nonce 由 helmet 生成；
- 访问日志默认脱敏敏感 query。

---

## 9. 配置读取

mizar 运行时读取：

- `config/app.json`：`name`、`port`、`cdn`、`assetsPathPrefix`；
- `config/apps.json`：多 SPA 清单；
- `config/configure.json`：`federation.remotes` 等运行时配置。

其余 `configure.json` 字段（lint、webpack、standalone、serverapi 等）由 alcor 编译期读取，见 [alcor README](../alcor/README.md)。

---

## 10. 已知边界

1. 页面作用域是默认值；需要跨页面状态用 `connectGlobal`，需要跨 SPA 持久化用服务端存储/localStorage。
2. 页面内同一个 connected 组件多实例共享一个 page-scoped slice；实例级隔离不在当前能力内。
3. 带组件数据 Suspense 的 streaming 页面会回退为缓冲文档（仍 chunked）；无组件数据 Suspense 的页面才是渐进流式。
4. 远程 bundle 内嵌套 connected 子组件的 hydration 自动挂载、远程 copy 的 `getStore`/`AppLink` 跨 bundle 状态，仍是已知限制。
5. 旧版 host 与新 remote 的 `connect` 需要宿主 2.1+ 的 shared 注入；跨版本部署需一起升级。
6. 服务端相对 `fetch` 只支持 `/api/`；其它相对路径请用 `initFetch` 或绝对地址。
7. 跨 SPA 跳转是整页请求；客户端 store 不跨 SPA 共享。
8. 页面 data 的 POP 缓存没有 TTL，也只保存当前 `pageKey` 的一个 params/query 签名；需要重新取数时使用 PUSH 导航或业务层失效处理。
