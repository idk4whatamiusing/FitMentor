// Open the native entry point before the router hydrates. The sign-in screen
// checks the stored session and forwards signed-in users to Home.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const dir = new URL("../dist-mobile/client/", import.meta.url);
const shell = new URL("_shell.html", dir);
const index = new URL("index.html", dir);

if (!existsSync(shell)) {
  console.error("mobile build missing _shell.html — run the SPA build first");
  process.exit(1);
}

const boot = `<script>(function(){var p=location.pathname;if(p==="/"||p==="/index.html"){history.replaceState(null,"","/signin")}})()</script>`;

let html = readFileSync(shell, "utf8");
if (html.includes("</head>")) {
  html = html.replace("</head>", `${boot}</head>`);
} else {
  html = boot + html;
}

writeFileSync(index, html);
console.log("mobile SPA ready: dist-mobile/client/index.html");
