# ToolDrawer chat prototype

Run `node prototypes/chat/build.mjs` from the repository root. Open `dist/ToolDrawer-chat.html` directly. The inline version uses a 700px scroll area for chat previews. Both files include all media. Neither is in the deployed site.

Run `node prototypes/chat/check.mjs` to rebuild and exercise both formats in Chrome and Playwright WebKit.

The conversation and connector animation are scripted. The setup dialog uses the project’s real host links and commands. Only the user can start setup.

The source photographs and cassette artwork were generated for this demo. ToolDrawer Voice rendered the two readings locally with Heart and George. The lemon is a ToolDrawer Cutout export, resized for the web. The lemonade receipts use fictional shops and prices. The build uses ToolDrawer’s receipt parser on the sample text. The editable table recalculates its total and exports the current values with ToolDrawer’s CSV writer. These files let the demo play without downloading models or sending prompts.

The Tools dialog uses the live entries in the project catalog at build time. It searches locally and opens each tool on tooldrawer.app. If available, cwebp shrinks the existing artwork for the preview. The GitHub links point at the private project repository. Update the visibility labels if the repository becomes public.
