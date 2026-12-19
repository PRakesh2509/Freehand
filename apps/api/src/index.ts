import { createApp } from "./app.js";

const app = createApp();
app.listen({ host: process.env.API_HOST || (process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1"), port: Number(process.env.API_PORT || 3001) }).catch((error: unknown) => {
  app.log.error(error);
  process.exitCode = 1;
});
