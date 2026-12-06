// Files imported with `with { type: "file" }` resolve to a path, embedded in compiled binaries.
declare module "*.wasm" {
  const path: string;
  export default path;
}
declare module "*/lbug_wasm.js" {
  const path: string;
  export default path;
}
// Files imported with `with { type: "text" }` resolve to their contents.
declare module "*/viewer.html" {
  const text: string;
  export default text;
}
declare module "*/web/index.html" {
  const text: string;
  export default text;
}
