// The Speech to Text engine for a tool that lives in its own file, such as Identify
// Speakers. That file borrows modules from the page, and a borrowed module loads with
// the page. This one is a few bytes, and the engine comes only when somebody asks for words.
export const speechEngine = () => import("./engine.js");
