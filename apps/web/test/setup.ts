import { GlobalRegistrator } from "@happy-dom/global-registrator";

// A real origin, as in the browser: the RPC client builds /rpc and /rpc/ws from location.origin.
GlobalRegistrator.register({ url: "http://localhost:5173" });
