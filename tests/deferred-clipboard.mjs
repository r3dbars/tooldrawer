// Install on a panel harness's per-test page. Each browser reply can arrive
// independently, including after the person has copied a newer result.
export function deferredClipboard({ allowFallback = false } = {}) {
  const writes = [], fallbacks = [];
  navigator.clipboard = { writeText(text) {
    const request = Promise.withResolvers();
    writes.push({ text, ...request });
    return request.promise;
  } };

  // Let the real legacyCopy reach execCommand. A no-op focus() would make
  // even an unwanted copy look like a harmless refusal.
  const create = document.createElement;
  document.createElement = tag => {
    const box = create(tag);
    if (tag !== "textarea") return box;
    const remove = box.remove.bind(box);
    box.focus = () => { document.activeElement = box; };
    box.select = () => box.setSelectionRange(0, box.value.length);
    box.setSelectionRange = (start, end) => { box.selectionStart = start; box.selectionEnd = end; };
    box.remove = () => {
      remove();
      if (document.activeElement === box) document.activeElement = document.body;
    };
    return box;
  };
  document.execCommand = command => {
    if (command !== "copy") return false;
    const box = document.activeElement;
    fallbacks.push(box.value.slice(box.selectionStart, box.selectionEnd));
    return allowFallback;
  };
  return { writes, fallbacks };
}
