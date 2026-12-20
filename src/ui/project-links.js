import registry from "../../server.json" with { type: "json" };

export const githubLink = `<a class="github" href="${registry.repository.url}" target="_blank" rel="noopener" aria-label="ToolDrawer on GitHub" title="ToolDrawer on GitHub"><img src="/art/apps/github-white.svg" width="22" height="22" alt=""></a>`;

// Feedback starts a draft. No content from the current tool is attached.
export const feedbackHref = "mailto:hello@tooldrawer.app?subject=ToolDrawer%20feedback";
export const projectLinks = `${githubLink}
<a class="feedback-link" href="${feedbackHref}" title="I’d love to hear what you think">Feedback</a>`;
