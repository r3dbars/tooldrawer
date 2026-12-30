// Render at build time so the tool name is available before JavaScript starts.
export const toolSwitch = `<button type="button" class="switcher" id="toolSwitch" data-td-control="extras.tool_switch" aria-haspopup="dialog" aria-controls="toolDrawer" aria-expanded="false" aria-label="Switch tool. Text to Speech is open.">
      <span class="sw-ico" id="toolSwitchIcon" aria-hidden="true"></span>
      <span class="sw-title"><span class="sw-name" id="toolSwitchName">Text to Speech</span><span class="sw-end" aria-hidden="true">
        <span class="kbd sw-kbd" id="toolSwitchKbd"></span>
        <svg class="sw-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><g class="sw-tray" stroke="none" shape-rendering="crispEdges">
          <path fill="#1b22c4" d="M2 6h20v15H2z"/>
          <path fill="#ff5428" d="M4 4h16v6H4z"/>
          <path fill="#3f55ff" d="M2 8h20v11H2z"/>
          <path fill="#a9b9ff" d="M2 8h20v1H2zM2 9h2v2H2zM6 9h2v2H6zM4 11h2v2H4zM18 9h2v2h-2z"/>
          <path fill="#1b22c4" d="M18 17h2v2h-2zM20 15h2v2h-2zM14 17h2v2h-2z"/>
        </g>
        <path d="M8 12l4 4 4-4"/></svg>
      </span></span>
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

// Only the build reads this. The mark lets page scripts drop it.
export const soundSwitch = /* @__PURE__ */ soundButton({ text: "Sound effects", solid: true });
