# Demos and onboarding

How people add ToolDrawer today, and how to switch to directory links once a listing is live. Submission steps, screenshots and the review video are in [directory submission](../connector-submission.md). Listing text is in [distribution](../distribution.md#listing-copy).

[files/voice-memo-script.txt](files/voice-memo-script.txt) is the fictional voice memo that `scripts/capture-claude-review.mjs` and `scripts/listing-media.mjs` read aloud for their screenshots.

## How people add ToolDrawer today

Until a directory listing is live, both hosts use the custom connector path. The steps on the homepage (`#add-claude`, `#add-chatgpt`), the docs page, the Add dialog and the no-script fallback all come from `SETUP` in [src/connectors.js](../../src/connectors.js).

**Claude.** The Add to Claude button opens Claude's prefilled **Add custom connector** form. If it doesn't open, go to **Customize** → **Connectors** → **Add** → **Add custom connector**. Choose **Continue**, keep **No sign-in**, then **Add**. In a chat, select **+** → **Connectors** and turn on ToolDrawer. Free allows one custom connector. On Team and Enterprise, an Owner adds it under **Organization settings** → **Connectors**. On a phone, add it once on claude.ai or in the desktop app. Connectors on the account then appear in the iPhone and Android apps.

**ChatGPT.** Add to ChatGPT copies the URL and opens chatgpt.com/plugins. Choose **+** → **Add custom MCP server**, name it ToolDrawer, paste the URL and choose no authentication. Accept the warning, choose **Create as a plugin**, then install it. In a new chat, type **@** and select ToolDrawer. Custom servers can be added on the web only. OpenAI documents them for Business and Enterprise/Edu. Other plans and workspace policies vary.

Sources, checked December 18, 2026:

- Claude: [add a connector that isn't in the directory](https://claude.com/docs/connectors/custom/add-unlisted), [install links](https://claude.com/docs/connectors/building/directory-vs-custom#share-an-install-link), [where connectors are available](https://claude.com/docs/extend/overview), [interactive connectors on iOS and Android](https://claude.com/docs/connectors/interactive), [help center](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
- ChatGPT: [connect from ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt), [custom MCP servers, web only](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt), [plugins in ChatGPT](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt)

Not confirmed from official pages: the exact label of ChatGPT's no-authentication choice, and whether a custom plugin added on the web renders its panel in the ChatGPT phone apps. The site copy avoids both claims.

## Switching to directory links

Set the public listing URL in `DIRECTORY_LISTINGS` in [src/connectors.js](../../src/connectors.js). Leave the other host empty until its listing is live.

```js
export const DIRECTORY_LISTINGS = Object.freeze({
  claude: "https://claude.ai/directory/connectors/tooldrawer",
  chatgpt: "",
});
```

Each host switches on its own. Its Add button, invite link, steps and phone note move to the listing. The ChatGPT button stops copying the MCP URL. The MCP URL and terminal commands stay for people who add the server by hand. `tests/plugin.test.mjs` checks the URL shape. Claude listings use `https://claude.ai/directory/connectors/<slug>`, and the slug is permanent. OpenAI does not document a listing URL format. Copy it from the published listing.

Set a URL only after the listing is public and has been installed from an unrelated account, as [directory submission](../connector-submission.md#sharing-before-directory-approval) requires. Run `npm run check` and the setup tests in [browser QA](../browser-qa.md#homepage-and-setup), then release through the normal process.
