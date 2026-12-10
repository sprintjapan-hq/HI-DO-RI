import express, { type Express } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import { clerkMiddleware } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import router from "./routes";
import pollBannersRouter from "./routes/poll-banners";
import pollPasscodeRouter from "./routes/poll-passcode";
import pollResponsesCsvRouter from "./routes/poll-responses-csv";
import { logger } from "./lib/logger";
import {
  CLERK_PROXY_PATH,
  clerkProxyMiddleware,
  getClerkProxyHost,
} from "./middlewares/clerkProxyMiddleware";

const app: Express = express();

// Trust exactly the proxy hops that sit in front of this server, never "true".
// `true` makes Express use the LEFT-most X-Forwarded-For entry, which the client can set freely,
// so IP-based rate limits (passcode brute-force, feature requests, analytics) could be bypassed
// by sending a different X-Forwarded-For on every request.
// With a hop count N, req.ip is the Nth address from the RIGHT of X-Forwarded-For (the address
// our own proxy appended). Published Replit apps sit behind one edge proxy, so the default is 1;
// set TRUST_PROXY_HOPS=2 if another proxy (e.g. Cloudflare) is put in front of Replit,
// and 0 when running without any proxy.
const trustProxyHops = Number.parseInt(process.env.TRUST_PROXY_HOPS ?? "1", 10);
app.set(
  "trust proxy",
  Number.isInteger(trustProxyHops) && trustProxyHops >= 0 ? trustProxyHops : 1,
);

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
// Include error handler for body too large in the same route
app.put(
  "/api/polls/:shareId/banner",
  express.raw({ 
    type: ['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'],
    limit: '5mb',
  }),
  (err: any, req: any, res: any, next: any) => {
    // Error handler for body too large (413)
    if (err && err.type === 'entity.too.large') {
      res.status(413).json({ error: "画像のサイズが大きすぎます。5MB以下の画像を選んでください。" });
    } else {
      next(err);
    }
  }
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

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
app.use("/api", pollPasscodeRouter);
app.use("/api", pollResponsesCsvRouter);

export default app;
