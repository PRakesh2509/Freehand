import { createApp } from "./app.js";

const app = createApp();
app.listen({ host: "0.0.0.0", port: Number(process.env.API_PORT || 3001) }).catch((error: unknown) => {
  app.log.error(error);
  process.exitCode = 1;
});
