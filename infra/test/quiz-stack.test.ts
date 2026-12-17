import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { QuizStack } from "../lib/quiz-stack.ts";

const template = Template.fromStack(new QuizStack(new App(), "Test"));

test("exactly one task runs, and a deploy never runs two at once", () => {
  template.hasResourceProperties("AWS::ECS::Service", {
    DesiredCount: 1,
    DeploymentConfiguration: Match.objectLike({ MinimumHealthyPercent: 0, MaximumPercent: 100 }),
  });
});

test("the load balancer checks the app's health endpoint", () => {
  template.hasResourceProperties("AWS::ElasticLoadBalancingV2::TargetGroup", { HealthCheckPath: "/healthz" });
});

test("snapshots are written to EFS", () => {
  template.hasResourceProperties("AWS::ECS::TaskDefinition", {
    ContainerDefinitions: [Match.objectLike({ MountPoints: [Match.objectLike({ ContainerPath: "/app/data" })] })],
  });
});

test("no NAT gateway is created", () => {
  template.resourceCountIs("AWS::EC2::NatGateway", 0);
});
