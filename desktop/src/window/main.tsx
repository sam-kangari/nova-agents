// The window's entry. It talks to the rest of the app only through `window.nova`.
import type { Bridge } from "../shared/types.ts";
import { render } from "./render.tsx";

render((window as unknown as { nova: Bridge }).nova);
