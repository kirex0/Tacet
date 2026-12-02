/** What headless mode changes in the web GUI, with no DOM. A gateway that sends no `mode` is a native one. */
export type GatewayMode = "native" | "headless";
export type NavView = "conversation" | "dashboard" | "files" | "rules" | "schedules" | "settings";

export const HEADLESS_NOTICE =
  "Headless MCP mode is active — chat runs in your external agent. Use Dashboard, Files and Cards here to monitor workers and approve actions.";

export const isHeadless = (mode: GatewayMode | undefined): boolean => mode === "headless";

/** The view to open on first load once the mode is known. */
export const initialView = (mode: GatewayMode | undefined): NavView => (isHeadless(mode) ? "dashboard" : "conversation");

/** Schedules need a native conductor, so headless hides them. */
export const navVisible = (view: NavView, mode: GatewayMode | undefined): boolean => !(isHeadless(mode) && view === "schedules");

/** The message composer calls the chat endpoint, which a headless gateway has no conductor for. */
export const showComposer = (mode: GatewayMode | undefined): boolean => !isHeadless(mode);
