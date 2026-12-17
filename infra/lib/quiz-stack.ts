import { fileURLToPath } from "node:url";
import { CfnOutput, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import { LoadBalancerV2Origin } from "aws-cdk-lib/aws-cloudfront-origins";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Platform } from "aws-cdk-lib/aws-ecr-assets";
import * as ecs from "aws-cdk-lib/aws-ecs";
import { ApplicationLoadBalancedFargateService } from "aws-cdk-lib/aws-ecs-patterns";
import * as efs from "aws-cdk-lib/aws-efs";
import { ApplicationProtocol } from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as logs from "aws-cdk-lib/aws-logs";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import type { Construct } from "constructs";

export type QuizStackProps = StackProps & {
  // Serve over HTTPS at this name, with its certificate and DNS record in the given Route 53 hosted zone.
  // Without it, CloudFront serves over HTTPS at its own *.cloudfront.net name.
  domain?: { name: string; zone: string };
};

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
// The node user of the official Node.js image, which the container runs as.
const NODE_UID = "1000";

// The app keeps its state in one process's memory, so exactly one task runs at a time.
export class QuizStack extends Stack {
  constructor(scope: Construct, id: string, props: QuizStackProps = {}) {
    super(scope, id, props);

    // Public subnets only, so there is no NAT gateway to pay for; tasks accept traffic from the ALB alone.
    const vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [{ name: "public", subnetType: ec2.SubnetType.PUBLIC }],
    });

    const adminToken = new secretsmanager.Secret(this, "AdminToken", {
      generateSecretString: { excludePunctuation: true, passwordLength: 32 },
    });

    const { domain } = props;
    const service = new ApplicationLoadBalancedFargateService(this, "Service", {
      vpc,
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
      desiredCount: 1,
      // Stop the old task before starting the new one, so two diverging copies of the state never run together.
      minHealthyPercent: 0,
      maxHealthyPercent: 100,
      circuitBreaker: { rollback: true },
      assignPublicIp: true,
      taskSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      // Behind CloudFront, the ALB admits CloudFront alone (below), so nobody can bypass HTTPS.
      openListener: domain !== undefined,
      taskImageOptions: {
        image: ecs.ContainerImage.fromAsset(REPO_ROOT, { platform: Platform.LINUX_ARM64 }),
        containerPort: 3000,
        secrets: { ADMIN_TOKEN: ecs.Secret.fromSecretsManager(adminToken) },
        logDriver: ecs.LogDrivers.awsLogs({ streamPrefix: "quiz", logRetention: logs.RetentionDays.ONE_MONTH }),
      },
      ...(domain && {
        protocol: ApplicationProtocol.HTTPS,
        redirectHTTP: true,
        domainName: domain.name,
        domainZone: route53.HostedZone.fromLookup(this, "Zone", { domainName: domain.zone }),
      }),
    });
    service.targetGroup.configureHealthCheck({ path: "/healthz" });
    // Open event streams would hold a replaced task for the default 300 s; clients reconnect by themselves.
    service.targetGroup.setAttribute("deregistration_delay.timeout_seconds", "10");

    // Snapshots on EFS survive task replacement. They are deleted with the stack, like everything else here.
    const fileSystem = new efs.FileSystem(this, "Data", { vpc, removalPolicy: RemovalPolicy.DESTROY });
    const accessPoint = fileSystem.addAccessPoint("AccessPoint", {
      path: "/data",
      createAcl: { ownerUid: NODE_UID, ownerGid: NODE_UID, permissions: "755" },
      posixUser: { uid: NODE_UID, gid: NODE_UID },
    });
    fileSystem.connections.allowDefaultPortFrom(service.service);
    fileSystem.grant(service.taskDefinition.taskRole, "elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite");
    service.taskDefinition.addVolume({
      name: "data",
      efsVolumeConfiguration: {
        fileSystemId: fileSystem.fileSystemId,
        transitEncryption: "ENABLED",
        authorizationConfig: { accessPointId: accessPoint.accessPointId, iam: "ENABLED" },
      },
    });
    service.taskDefinition.defaultContainer!.addMountPoints({
      containerPath: "/app/data",
      sourceVolume: "data",
      readOnly: false,
    });

    if (domain) {
      new CfnOutput(this, "Url", { value: `https://${domain.name}/` });
    } else {
      const cloudFrontPrefixList = ec2.PrefixList.fromLookup(this, "CloudFrontPrefixList", {
        prefixListName: "com.amazonaws.global.cloudfront.origin-facing",
      });
      service.loadBalancer.connections.allowFrom(ec2.Peer.prefixList(cloudFrontPrefixList.prefixListId), ec2.Port.tcp(80));
      const distribution = new cloudfront.Distribution(this, "Cdn", {
        defaultBehavior: {
          origin: new LoadBalancerV2Origin(service.loadBalancer, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          // Every response is live state, so nothing is cached and every request reaches the app.
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          // Players' tokens travel in query strings and the admin token in the Authorization header.
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,
        },
      });
      new CfnOutput(this, "Url", { value: `https://${distribution.distributionDomainName}/` });
    }

    new CfnOutput(this, "AdminTokenCommand", {
      value: `aws secretsmanager get-secret-value --secret-id ${adminToken.secretArn} --query SecretString --output text`,
    });
  }
}
