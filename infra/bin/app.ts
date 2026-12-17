import { App } from "aws-cdk-lib";
import { QuizStack } from "../lib/quiz-stack.ts";

const app = new App();
const domainName: string | undefined = app.node.tryGetContext("domainName");
const hostedZone: string | undefined = app.node.tryGetContext("hostedZone");
if (Boolean(domainName) !== Boolean(hostedZone)) {
  throw new Error("pass domainName and hostedZone together, or neither");
}

new QuizStack(app, "LiveQuiz", {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION },
  domain: domainName && hostedZone ? { name: domainName, zone: hostedZone } : undefined,
});
