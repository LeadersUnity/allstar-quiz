import assert from "node:assert/strict";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { QuizStack } from "../lib/quiz-stack.ts";

// Looking up CloudFront's prefix list needs a concrete account and region.
const env = { account: "123456789012", region: "ap-northeast-1" };
const template = Template.fromStack(new QuizStack(new App(), "Test", { env }));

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

test("without a domain, CloudFront serves HTTPS and alone reaches the load balancer", () => {
  template.hasResourceProperties("AWS::CloudFront::Distribution", {
    DistributionConfig: Match.objectLike({
      DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: "redirect-to-https" }),
    }),
  });
  const albGroups = template.findResources("AWS::EC2::SecurityGroup", {
    Properties: { GroupDescription: Match.stringLikeRegexp("LB") },
  });
  for (const sg of Object.values(albGroups)) {
    assert.equal(sg.Properties.SecurityGroupIngress, undefined);
  }
  template.hasResourceProperties("AWS::EC2::SecurityGroupIngress", {
    SourcePrefixListId: Match.anyValue(),
    FromPort: 80,
  });
});
