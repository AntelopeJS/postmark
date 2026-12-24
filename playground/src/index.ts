import { Send } from "@antelopejs/interface-email";
import { Logging } from "@antelopejs/interface-core/logging";

const { POSTMARK_SENDER, POSTMARK_SERVER_TOKEN, TEST_EMAIL } = process.env;

export function construct(): void {
  Logging.Info("Email playground initialized");
}

export async function start(): Promise<void> {
  if (!POSTMARK_SENDER || !POSTMARK_SERVER_TOKEN || !TEST_EMAIL) {
    Logging.Error(
      "Set POSTMARK_SERVER_TOKEN, POSTMARK_SENDER and TEST_EMAIL to send the test email",
    );
    return;
  }

  Logging.Info(`=== Sending test email (to: ${TEST_EMAIL}) ===`);

  const result = await Send({
    from: { email: POSTMARK_SENDER, name: "AntelopeJS" },
    to: TEST_EMAIL,
    subject: "[Postmark Test] Email Test",
    html: `
      <h1>Test email</h1>
      <p>This email tests the Postmark provider of the email interface.</p>
      <p><a href="https://antelopejs.com">Visit AntelopeJS</a></p>
    `,
    text: "Test email. Open the HTML version to see the content.",
    tracking: { opens: true, clicks: true },
    tags: ["playground-test"],
  });

  if (result.success) {
    Logging.Info(`Email sent successfully! MessageId: ${result.messageId}`);
  } else {
    Logging.Error("Failed to send email:", result.error?.message);
  }
}
