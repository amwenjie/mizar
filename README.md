# mizar v3.0.0

mizar 是同构 React 运行时：一个源码同时运行在服务端与浏览器，负责 Entry、路由、渲染模式、模块状态、数据加载、远程组件和 SSR 沙箱。构建交给 [alcor](../alcor/README.md)。


## 1. 能力

- Entry 是拓扑单位：一个 Entry 描述一个 SPA 的路由、basePath、渲染模式和 build id。
- 服务端页面路由 = 所有 Entry 的路由并集 + `ServerRoutes`；客户端只拿到当前 Entry。
- 渲染模式：`server` / `hydrate` / `csr`，支持 Entry 级和 Page 级。
- 模块状态：`defineStateful` 声明，hooks 访问；页面、组件、全局三种 scope。
- 数据：页面和组件都可声明静态 `getInitialData`；服务端直接执行，浏览器按 DataTransport 规则取数。
- 远程：远程应用暴露页面/组件，宿主通过 RemoteBoundary 加载；服务端远程 bundle 在受限沙箱执行。
- 最小数据：根 SPA 的 boot 不包含 app 表；非根 basePath 只带 `app.base`；server-only 页面不带 boot。
- 安全：`src/server` 的代码/密钥不会进入 client；远程 server bundle 没有宿主 process/global/fs。

## 2. 目录约定

```txt
src/
  isomorphic/          # 同构源码：页面、组件、Entry
    index.ts           # 单 SPA 入口；多 SPA 用 spa1.ts / spa2.ts ...
    pages/
      Home/
        index.tsx
        reducer.ts
        initialState.ts
    common/components/
      Counter/
        index.tsx
        reducer.ts
  server/              # 仅服务端：WebServer、API、ServerRoutes、密钥
    index.ts
    apis/
    meta.ts
  standalone/          # 可选：独立页面包
config/
  app.json
  configure.json
```

## 3. Entry

`src/isomorphic/<entry>.ts(x)` 默认导出 Entry 描述符：

```ts
import { defineEntry } from "mizar/iso/entry";
import routers from "./routers/index";

export default defineEntry({
    routes: routers,
});
```

多 SPA：

```ts
// src/isomorphic/spa1.ts
export default defineEntry({ routes: spa1Routes });

// src/isomorphic/spa2.ts
export default defineEntry({
    basePath: "/admin",
    routes: spa2Routes,
});
```

字段：

| 字段 | 说明 |
| --- | --- |
| `routes` | 该 Entry 的完整页面路由 |
| `basePath` | 可选 URL 前缀，只拼接本 Entry 路由，不参与同/跨 SPA 判定 |
| `render` | `server` / `hydrate` / `csr`，默认 `hydrate` |
| `meta` | 页面 meta 生成 |
| `mountId` | 自动挂载的 DOM id，默认 `app` |
| `navigation` | `server` / `client`，默认 `server` |
| `exposes` | 远程应用暴露的模块（alcor 使用） |

Entry id 由 alcor 从文件路径注入；它只是 build/asset 标识，不参与路由，也不要求业务声明 app 名。

### 3.1 服务端

```ts
import WebServer from "mizar/server/index";
import { bootstrap } from "mizar/server/bootstrap";
import spa1 from "../isomorphic/spa1";
import spa2 from "../isomorphic/spa2";
import serverRoutes from "./routes";
import meta from "./meta";

const server = new WebServer({ compress: true });

await bootstrap(server)(
    [spa1, spa2],
    meta,
    {
        serverRoutes,
        renderOverride: false,
    },
);
```

`bootstrap` 只接受 Entry 描述符（单个或数组）。服务端会：

- 计算所有 Entry 的路由并集；
- 根据 URL 选择 Entry；
- 自动追加 terminal 404；
- 把 `ServerRoutes` 作为隐藏的服务端路由图挂载；
- 将 Entry 路由注入 client boot（当前 Entry）。

### 3.2 浏览器

`defineEntry` 在浏览器检测到 `window.__MIZAR__` 后自动挂载，不需要手写 `bootstrap(...)()`。

## 4. 有状态模块

`defineStateful` 声明模块拥有 reducer/scope；组件内部只用 hooks 访问，不注入 state/dispatch props。

```tsx
// src/isomorphic/pages/Counter/index.tsx
import { defineStateful } from "mizar/iso/defineStateful";
import { useModuleState, useModuleDispatch } from "mizar/iso/hooks";

function Counter() {
    const count = useModuleState((state: any) => state.count);
    const dispatch = useModuleDispatch();
    return (
        <button onClick={() => dispatch({ type: "counterAdd" })}>
            {count}
        </button>
    );
}

Counter.getInitialData = async function getInitialData(initFetch) {
    return { count: 1 };
};

export default defineStateful(Counter);
```

同目录必须有 `reducer.ts`。alcor 在编译期注入 reducer 和路径 ModuleId：

```txt
defineStateful(Counter)
-> defineStateful(Counter, alcorInjectedReducer, "pages/Counter")
```

ModuleId 由 `src/isomorphic` 下的路径派生（`pages/Counter`、`common/components/Counter`），不使用目录名作为唯一标识。

### 4.1 页面 / 组件 / 全局 scope

- 页面组件自己 `defineStateful`：页面 base scope。
- 页面内的组件 `defineStateful`：组件 scope，key 由页面 + ModuleId 派生。
- 跨页面共享组件：`defineGlobalStateful`，全局 scope。
- 无状态子组件继承最近的 `defineStateful` scope。

页面数据：

```tsx
const data = useModuleState((state: any) => state.data);
```

页面本身可直接用 `usePageState`：

```tsx
const data = usePageState((state: any) => state.data);
```

### 4.2 dispatch

```tsx
const dispatch = useModuleDispatch();        // 当前模块 scope
const dispatchPage = usePageDispatch();      // 当前页面 base scope
const dispatchGlobal = useGlobalDispatch();  // 当前模块的全局 scope
```

- 页面组件：`useModuleDispatch` / `usePageDispatch` 都是页面 scope。
- 有状态子组件：`useModuleDispatch` 是自己的组件 scope。
- 子组件要通知父页面：父页面传 callback，或子组件用 `usePageDispatch` 显式发页面 action。
- store 只能通过 action 改变；不想动 store 的 UI 通知用 React callback/context。

### 4.3 全局组件

```tsx
import { defineGlobalStateful } from "mizar/iso/defineStateful";

function GlobalCart() {
    const count = useModuleState((state: any) => state.count);
    const dispatch = useModuleDispatch();
    return <button onClick={() => dispatch({ type: "globalCartAdd" })}>{count}</button>;
}

GlobalCart.getInitialData = async () => ({ count: 1 });

export default defineGlobalStateful(GlobalCart);
```

## 5. 路由与 URL

路由是 react-router 的 `RouteObject[]`：

```tsx
const routes = [
    { path: "/", element: <Home />, name: "Home" },
    { path: "/detail/:id", element: <Detail />, name: "Detail" },
    { path: "*", element: <NotFound />, name: "NotFound", notFound: true },
];
```

- `basePath` 只负责生成本 Entry 的完整 URL pattern。
- `/admin` 与 `/admin/video` 属于同一 Entry，不因为前缀不同而整页跳转。
- 跨 Entry 的 URL 由 `AppLink` / 导航逻辑整页请求；当前 Entry 内的 URL 走 client router。
- 服务端 route table 永远包含所有 Entry 的路由；客户端只拿到当前 Entry 的路由。
- 浏览器启动时只在自己的 URL view 内挂载：`basePath="/admin"` 的 Entry 不会在 `/.well-known/...` 等外部 URL 上拿 `basename="/admin"` 去 hydrate；这种情况直接不挂载，由服务端 404 负责。
- 服务端 catch-all 同样受 basePath 约束：`/admin` 的 `*` / `notFound` 不会接管 `/.well-known/...`；basePath 之外的未知 URL 走 terminal 404，不会进入任何 basename router。

`AppLink`：

```tsx
import { AppLink } from "mizar/iso/components/AppLink";

<AppLink to="/admin/video/1">去 spa2</AppLink>
```

## 6. 渲染模式

```ts
type IRenderMode = "server" | "hydrate" | "csr";
```

- `server`：SSR，不输出 client boot，不 hydration；页面代码不应进入 client bundle。
- `hydrate`：SSR + client hydration，默认。
- `csr`：输出 shell，浏览器渲染。

Entry 级：

```ts
export default defineEntry({ render: "csr", routes });
```

Page 级：

```ts
{ path: "/dashboard", element: <Dashboard />, render: "csr" }
```

`render: "server"` 的 Entry 不会被 alcor 打包 client；`ServerRoutes` 的页面也不会进入 client。

### 6.1 请求级覆盖

`_notssr` 默认关闭，只能把客户端可渲染页面降为 `csr`，不能把 `server` 页面降级：

```ts
await bootstrap(server)(entries, meta, { renderOverride: true });
```

或：

```ts
new WebServer({ notSSR: true });
```

## 7. ServerRoutes

只存在于服务端、绝不能进入 client bundle 的页面放到 `src/server`：

```tsx
// src/server/routes.tsx
export default [
    { path: "/server-only", element: <ServerOnly /> },
    { path: "/protected", element: <Protected /> },
];
```

```ts
await bootstrap(server)(entries, meta, { serverRoutes });
```

`ServerRoutes` 参与服务端路由并集，但不注入 client boot。页面内的 `render: "server"` 只是纵深防御，不能代替这个构建边界。

## 8. getInitialData

页面/组件可以声明静态方法：

```tsx
Page.getInitialData = async function getInitialData(initFetch, options) {
    const res = await initFetch({
        method: "POST",
        url: "/api/article",
        params: { id: options.params.id },
        data: { key: 1 },
    });
    return {
        title: "article",
        data: {
            count: -2,
            text: res.data.text,
        },
    };
};
```

- `options` 包含 `params`、`query`、`body`。
- 返回值会进入该页面/组件的 scope。
- 服务端 SSR 直接执行；浏览器导航/挂载按 DataTransport 执行。
- 返回 `{ title, ... }` 的 `title` 可进入页面 meta。

## 9. DataTransport

`initFetch` 在三种运行时的行为：

| 运行时 | 行为 |
| --- | --- |
| 服务端本地 | 进程内调用 `/api`，请求携带当前请求的 cookie/header |
| 服务端远程 | 只允许远程 owner 的 origin；按远程 `apiBase` 转发 |
| 浏览器 | 普通 HTTP；远程组件的相对地址绑定到远程 origin |

业务代码只写 `fetch("/api/...")` 或 `initFetch({ url: "/api/..." })`；不需要知道自己是本地、远程还是 SSR。

## 10. 远程组件

远程应用在 `config/configure.json` 声明 exposes：

```json
{
  "federation": {
    "name": "micro_1",
    "exposes": {
      "./counting": "./src/isomorphic/common/components/Counting",
      "./globalTip": "./src/isomorphic/common/components/GlobalTip"
    }
  }
}
```

宿主使用：

```tsx
import { RemoteBoundary } from "mizar/iso/components/RemoteBoundary";

<RemoteBoundary
    module="micro_1/counting"
    name="micro_1"
    fallback={<div>remote unavailable</div>}
/>
```

- 远程组件与本地组件使用同一套 `defineStateful` / hooks / DataTransport。
- 远程组件不得打包 React/Redux 等基础依赖，由宿主提供。
- 远程名称隔离；远程组件 scope 归属加载它的页面/宿主。
- 远程 server bundle 走标准 `init(shareScope)` / `get("./expose")` container，在受限 VM 中执行。
- 远程失败/超时会渲染 fallback，不阻塞页面其他内容。
- 宿主先启动、远程后启动时，**没有后台轮询**。每次 SSR 请求只对当前失败的 remote 做最多 2 次请求内探测；仍失败就渲染 fallback 并记录失败。下一次请求会再次正常探测，恢复后即可用，不需要重启宿主。

## 11. 安全与最小数据

- 密钥、数据库、内部 API 只放 `src/server`。
- client 构建拒绝导入 `src/server` / 服务端配置。
- 远程 server bundle 的 `process` 只有安全字段；没有宿主 `global`、`fs`、`child_process`。
- 远程 `fetch` 只允许声明的 origin；有执行超时。
- client boot 只包含当前 Entry 的路由/数据，不含全站 app 表、全量 remote 表。
- CSP：mizar 为 boot script、root-font script 和 root-font `<style>` 使用同一请求 nonce；`style-src` 带 nonce，因此不需要 `unsafe-inline`。业务代码应使用 CSS class，不要用 React `style` 属性，否则会被严格 `style-src` 拦截。
- 根单 SPA 的 boot 不含 `app`；非根 basePath 只带 `app.base`；server-only 页面不带 boot。

## 12. 常用 API

```ts
// Entry
import { defineEntry } from "mizar/iso/entry";

// 有状态模块
import { defineStateful, defineGlobalStateful } from "mizar/iso/defineStateful";

// hooks
import {
    useModuleState,
    useModuleDispatch,
    useModuleContext,
    usePageState,
    usePageDispatch,
    useGlobalState,
    useGlobalDispatch,
    useAppNavigate,
} from "mizar/iso/hooks";

// 组件
import { AppLink } from "mizar/iso/components/AppLink";
import { RemoteBoundary } from "mizar/iso/components/RemoteBoundary";

// 服务端
import WebServer from "mizar/server/index";
import { bootstrap } from "mizar/server/bootstrap";
```

## 13. 类型检查

```bash
tsc -p tsconfig.json --noEmit
```
