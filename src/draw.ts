// The page inside the drawing window: Excalidraw alone, away from the app's own styles and keys.
// The app (drawing.ts) gives it the scene and is told of every change.

import "@excalidraw/excalidraw/index.css";
import { Excalidraw, getSceneVersion, restore, serializeAsJSON } from "@excalidraw/excalidraw";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Scene } from "./drawing";

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}
// Its fonts come with the app, not from its own server.
window.EXCALIDRAW_ASSET_PATH = new URL(`${import.meta.env.BASE_URL}excalidraw/`, location.href).href;

export interface Mount {
  scene: Scene;
  dark: boolean;
  onChange: (scene: () => Scene) => void;
}

function mount({ scene, dark, onChange }: Mount): void {
  const data = restore(scene as unknown as Parameters<typeof restore>[0], null, null);
  let version = getSceneVersion(data.elements);
  let background = data.appState.viewBackgroundColor;
  createRoot(document.getElementById("root")!).render(
    createElement(Excalidraw, {
      initialData: { ...data, scrollToContent: true },
      theme: dark ? "dark" : "light",
      autoFocus: true,
      UIOptions: { canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: false } },
      onChange: (elements, state, files) => {
        const now = getSceneVersion(elements);
        // Also called when only the view moved.
        if (now === version && state.viewBackgroundColor === background) return;
        version = now;
        background = state.viewBackgroundColor;
        onChange(() => JSON.parse(serializeAsJSON(elements, state, files, "local")) as Scene);
      },
    }),
  );
}

window.frameElement?.dispatchEvent(new CustomEvent("drawing-ready", { detail: mount }));
