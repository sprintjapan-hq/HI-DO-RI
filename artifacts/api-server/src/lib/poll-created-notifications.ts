import { randomUUID } from "node:crypto";
import { logger } from "./logger";
import { sendSlackMessage, type SlackMessage } from "./feature-request-notifications";
import {
  buildPollCreatedMessage,
  type PollCreatedNotification,
} from "./poll-created-message";

export { buildPollCreatedMessage } from "./poll-created-message";

type Options = {
  sendSlackMessage?: (message: SlackMessage) => Promise<void>;
  timeoutMs?: number;
};

export async function sendPollCreatedNotification(
  input: PollCreatedNotification,
  options: Options = {},
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const channel = process.env.FEATURE_REQUEST_SLACK_CHANNEL_ID;
    if (!channel) {
      logger.warn("Poll creation Slack notification skipped: channel is not configured");
      return;
    }
    const send = options.sendSlackMessage ?? sendSlackMessage;
    const message: SlackMessage = {
      channel,
      text: buildPollCreatedMessage(input),
      client_msg_id: randomUUID(),
    };
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Slack notification timed out")),
        options.timeoutMs ?? 5_000,
      );
      timer.unref();
    });
    await Promise.race([Promise.resolve().then(() => send(message)), timeout]);
  } catch (error) {
    logger.error({ err: error }, "Poll creation Slack notification failed");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function notifyPollCreated(
  poll: { title: string; createdAt: Date; passcodeHash?: string | null },
  candidateCount: number,
): void {
  try {
    // Defer delivery until after the current handler can send its response.
    setImmediate(() => {
      try {
        void sendPollCreatedNotification({
          title: poll.title,
          candidateCount,
          createdAt: poll.createdAt,
          hasPasscode: !!poll.passcodeHash,
        }).catch(() => {});
      } catch {
        // Never let notification errors affect poll creation.
      }
    });
  } catch {
    // Never let notification errors affect poll creation.
  }
}
