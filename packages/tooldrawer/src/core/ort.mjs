// ESM evaluates dependencies in order. An assignment in this module's body
// would run too late, after the native binding has already loaded.
import "./ort-env.mjs";
export { default } from "onnxruntime-node";
export * from "onnxruntime-node";
