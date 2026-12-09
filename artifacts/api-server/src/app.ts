import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import { clerkMiddleware } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import router from "./routes";
import pollBannersRouter from "./routes/poll-banners";
import { logger } from "./lib/logger";
import {
  CLERK_PROXY_PATH,
  clerkProxyMiddleware,
  getClerkProxyHost,
} from "./middlewares/clerkProxyMiddleware";

const app: Express = express();

app.set("trust proxy", true);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
app.use(cors({ credentials: true, origin: true }));

// Banner upload endpoint needs raw body parsing (before express.json())
app.put("/api/polls/:shareId/banner", express.raw({ 
  type: ['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'],
  limit: '5mb',
}));

// Error handler for banner upload body too large (413)
app.use("/api/polls/:shareId/banner", (err: any, req: any, res: any, next: any) => {
  if (err && err.type === 'entity.too.large') {
    res.status(413).json({ error: "画像のサイズが大きすぎます。5MB以下の画像を選んでください。" });
  } else {
    next(err);
  }
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(
  clerkMiddleware((req) => ({
    publishableKey: publishableKeyFromHost(
      getClerkProxyHost(req) ?? "",
      process.env.CLERK_PUBLISHABLE_KEY,
    ),
  })),
);

app.use("/api", router);
app.use("/api", pollBannersRouter);

export default app;
