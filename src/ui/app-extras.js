import { library } from "./library.js";
import { intentFor, fallbackTools } from "../tools/intent.js";
import { workflowIntent } from "../tools/workflow-intent.js";

const helpers = { intentFor, fallbackTools, workflowIntent };
export function getIntentHelpers() { return helpers; }
export function loadIntentHelpers() { return Promise.resolve(helpers); }
export function getLibrary() { return library; }
export function loadLibrary() { return Promise.resolve(library); }
