// Render at build time so the tool name is available before JavaScript starts.
export const toolSwitch = `<button type="button" class="switcher" id="toolSwitch" data-td-control="extras.tool_switch" aria-haspopup="dialog" aria-controls="toolDrawer" aria-expanded="false" aria-label="Switch tool. Text to Speech is open.">
      <span class="sw-ico" id="toolSwitchIcon" aria-hidden="true"></span>
      <span class="sw-name" id="toolSwitchName">Text to Speech</span>
      <span class="sw-end" aria-hidden="true">
        <span class="kbd sw-kbd" id="toolSwitchKbd">⌘K</span>
        <svg class="sw-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10l5 5 5-5"/></svg>
      </span>
    </button>`;

// The one sound effects button. setupSound in sfx.js finds it by id, sets
// aria-pressed and the title, and counts presses as "extras.sound", so it has
// no tag. Each page styles it; `.waves` shows when on and `.mute` when off.
// `text` adds a visible label, `solid` fills the speaker.
export function soundButton({ className = "", title = "", text = "", solid = false } = {}) {
  const attrs = (className ? ` class="${className}"` : "") + (title ? ` title="${title}"` : "");
  return `<button type="button" id="sound"${attrs} aria-pressed="false" aria-label="Sound effects">${text ? `<span>${text}</span>` : ""}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3z"${solid ? ' fill="currentColor"' : ""}/>
<path class="waves" d="M15 9q3 3 0 6m3-9q6 6 0 12"/><path class="mute" d="m16 10 5 5m0-5-5 5"/></svg></button>`;
}

export const soundSwitch = soundButton({ text: "Sound effects", solid: true });
