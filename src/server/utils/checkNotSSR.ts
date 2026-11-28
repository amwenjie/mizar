export default function(query: any): boolean {
    return !!query && typeof query === "object" && "_notssr" in query;
}