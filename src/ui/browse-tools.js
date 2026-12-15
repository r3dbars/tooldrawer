// Hand off one filter in this tab only. A cancelled navigation must not
// leave typed text in session storage. New tabs always get the plain link.
export function browseTools(event, value) {
  const query = value.trim().slice(0, 200);
  if (!query || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const handoff = () => {
    try { sessionStorage.setItem("td:find", JSON.stringify({ query, time: Date.now() })); } catch {}
  };
  addEventListener("pagehide", handoff, { once: true });
  setTimeout(() => removeEventListener("pagehide", handoff), 10000);
  location.assign("/tools#find");
  event.preventDefault();
}
