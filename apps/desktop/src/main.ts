import { installWindowFrame } from "./app/tauriFrame";
import { uiContext } from "./app/state";
import { installWallpaper } from "./app/wallpaper";
import "./styles.css";
import "./appearance.css";
import "./profile-editor.css";
import "./message-cards.css";
import "./presence-menu.css";
import "./themes.css";
import "./assistant-chat.css";
import "./voice-profile.css";
import "./voice-stage.css";
import { bootstrapDesktopApp } from "./app/bootstrap";
import { installExternalLinks } from "./app/tauriLinks";

const container = document.querySelector<HTMLDivElement>("#app");

if (!container) {
  throw new Error("Missing #app container");
}

void installWindowFrame(() => uiContext.voiceMgr?.leave());
void installWallpaper();
installExternalLinks();
bootstrapDesktopApp(container);
