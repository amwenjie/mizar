import axios from "axios";
import { resolveRemoteUrl } from "./remoteRequest.js";

/**
 * Per-remote axios base URL setup.
 *
 * The Babel plugin injects this side-effect import into remote modules that use
 * axios. It sets only the default baseURL, before component code runs, so
 * interceptors still see the original relative config.url (e.g. "/api/count").
 * Axios applies baseURL after request interceptors.
 *
 * In the remote's own app resolveRemoteUrl("/") stays "/", so nothing changes.
 */
const origin = resolveRemoteUrl("/");
if (origin !== "/" && !axios.defaults.baseURL) {
    axios.defaults.baseURL = origin;
}

export default axios;
