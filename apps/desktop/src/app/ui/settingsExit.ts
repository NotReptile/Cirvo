import { uiContext } from "../state";
import { guardProfileExit } from "./profileSettingsEditor";
import { guardChannelExit } from "./channelSettingsDraft";
import { guardCategoryExit } from "./modals";
import { guardRoleExit } from "./workspaceRoles";
import { guardWorkspaceExit } from "./workspaceSettings";
import { guardCreateChannelExit } from "./channelCreate";
import { guardAdminExit } from "./admin";

// Keyboard and pointer dismissal share the same route.
export function guardSettingsExit(next: () => void): void {
  if (uiContext.state.modal === "settings") guardProfileExit(next);
  else if (uiContext.state.modal === "admin") guardAdminExit(next);
  else if (uiContext.state.modal === "channelSettings") guardChannelExit(next);
  else if (uiContext.state.modal === "categoryPermissions") guardCategoryExit(next);
  else if (uiContext.state.modal === "workspaceRoles") guardRoleExit(next);
  else if (uiContext.state.modal === "workspaceSettings") guardWorkspaceExit(next);
  else if (uiContext.state.modal === "createChannel") guardCreateChannelExit(next);
  else next();
}
