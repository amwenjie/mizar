export default function (url) {
    if (typeof url !== "string" || url.length === 0) {
        return "/";
    }
    let len = url.indexOf("?");
    if (len < 0) {
        len = url.length;
    }
    const pathname = url.slice(0, len);
    return pathname || "/";
}