// AWS の構成（MVP）：ALB → ECS Fargate（アプリ 1 つ）→ RDS PostgreSQL。鍵は Secrets Manager。
// 手順は ../docs/trial-aws.md を参照。
import { App, Stack, Duration, RemovalPolicy, CfnOutput } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecsp from 'aws-cdk-lib/aws-ecs-patterns';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as sm from 'aws-cdk-lib/aws-secretsmanager';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';

const app = new App();
const ctx = (key: string, fallback = ''): string => String(app.node.tryGetContext(key) ?? fallback);
const certArn = ctx('certArn');           // HTTPS 用の証明書（ACM）。本番では必ず指定する
const aiSecretArn = ctx('aiSecretArn');   // AI の API キーを入れたシークレットの ARN。未設定では停止
const aiModel = ctx('aiModel');           // 相談・下書きに使う AI モデルの名前
const aiModelEmbed = ctx('aiModelEmbed'); // 資料さがしに使う埋め込みモデルの名前（なくても動く）
const geminiSecretArn = ctx('geminiSecretArn'); // Gemini の API キーを入れたシークレットの ARN（省略可。GPT と両方入れてもよい）
const loginSecretArn = ctx('loginSecretArn');   // 「Google／Microsoft でログイン」の鍵をまとめたシークレットの ARN（運営者画面のログインにも使う）。docs/login.md
const operatorEmails = ctx('operatorEmails');   // 運営者画面 /operator に入れる Google アカウント（カンマ区切り）。空なら、運営者画面には だれも入れない
const connectSecretArn = ctx('connectSecretArn'); // ドライブ・OneDrive 連携の鍵をまとめたシークレットの ARN（なければ連携は「準備中」と出る）。docs/connect.md
const baseUrl = ctx('baseUrl');           // 利用者が開く https の住所（例：https://hoiku.example.jp）。連携の戻り先（リダイレクト URI）に使う

if (!certArn || !/^https:\/\/[a-zA-Z0-9.-]+$/.test(baseUrl)) throw new Error('HTTPS の certArn と baseUrl が必要です。');
if (ctx('seedDemo') || ctx('tasks','1') !== '1') throw new Error('デモ法人なし、タスク1台で運用してください。');
if (!((aiSecretArn && aiModel) || (geminiSecretArn && ctx('geminiModel')))) throw new Error('AI シークレットARNと対応するモデルIDが必要です。');
if (ctx('aiProvider') && !['openai', 'gemini'].includes(ctx('aiProvider'))) throw new Error('aiProvider は openai または gemini を選んでください。');
if ((aiSecretArn && !aiModel) || (geminiSecretArn && !ctx('geminiModel')) ||
    (ctx('aiProvider') === 'gemini' && !geminiSecretArn) || (ctx('aiProvider') === 'openai' && !aiSecretArn))
  throw new Error('各提供元に対応するキーとモデルの組を指定してください。');
if (!loginSecretArn || !operatorEmails) throw new Error('運営者のログイン設定が必要です。');
const stack = new Stack(app, ctx('stackName', 'HoikuWorkspace'), {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: ctx('region', process.env.CDK_DEFAULT_REGION ?? 'ap-northeast-1') },
  description: 'Hoiku workspace on Fargate and RDS',
});

// ネットワーク：アプリは外向きの通信（AI の API）が要るので公開サブネット、DB は外から届かないサブネットに置く
const vpc = new ec2.Vpc(stack, 'Vpc', {
  maxAzs: 2, natGateways: 0,
  subnetConfiguration: [
    { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
    { name: 'db', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
  ],
});

// データベース：暗号化・毎日のバックアップ（7 日分）・うっかり消し防止
const db = new rds.DatabaseInstance(stack, 'Db', {
  engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 }),
  instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.SMALL),
  vpc, vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
  databaseName: 'hoiku', credentials: rds.Credentials.fromGeneratedSecret('hoiku'),
  allocatedStorage: 20, maxAllocatedStorage: 100, storageEncrypted: true,
  multiAz: ctx('multiAz') === 'true',
  backupRetention: Duration.days(7), deletionProtection: true, removalPolicy: RemovalPolicy.RETAIN,
});

const environment: Record<string, string> = { PORT: '8080', COOKIE_SECURE:'1', AI_SAMPLE:'0', DB_SSL:'verify-full', DB_SSL_CA:'/app/certs/rds-global-bundle.pem', AWS_DEPLOYMENT:'1' };
if (aiModel && ctx('aiProvider') !== 'gemini') environment.AI_MODEL_CHAT = aiModel;
if (aiModelEmbed) environment.AI_MODEL_EMBED = aiModelEmbed;
// モデルの名前は、ここ（環境変数）か、運営者画面の「モデルの設定」で決める（コードには書かない）
for (const [k, name] of [['aiProvider', 'AI_PROVIDER'], ['aiModelFast', 'AI_MODEL_FAST'], ['aiModelPremium', 'AI_MODEL_PREMIUM'], ['geminiModel', 'GEMINI_MODEL_CHAT'], ['geminiModelPremium', 'GEMINI_MODEL_PREMIUM']] as const) if (ctx(k)) environment[name] = ctx(k);
if (operatorEmails) environment.OPERATOR_EMAILS = operatorEmails;   // OPERATOR_DEV（仮の入口）は、ここでは決して入れない
if (ctx('imageModel')) environment.AI_MODEL_IMAGE=ctx('imageModel');
if (baseUrl) environment.APP_BASE_URL = baseUrl.replace(/\/+$/, '');
const secrets: Record<string, ecs.Secret> = {
  DB_HOST: ecs.Secret.fromSecretsManager(db.secret!, 'host'),
  DB_PORT: ecs.Secret.fromSecretsManager(db.secret!, 'port'),
  DB_USER: ecs.Secret.fromSecretsManager(db.secret!, 'username'),
  DB_PASSWORD: ecs.Secret.fromSecretsManager(db.secret!, 'password'),
  DB_NAME: ecs.Secret.fromSecretsManager(db.secret!, 'dbname'),
};
if (aiSecretArn) secrets.OPENAI_API_KEY = ecs.Secret.fromSecretsManager(sm.Secret.fromSecretCompleteArn(stack, 'AiKey', aiSecretArn));
if (geminiSecretArn) secrets.GEMINI_API_KEY = ecs.Secret.fromSecretsManager(sm.Secret.fromSecretCompleteArn(stack, 'GeminiKey', geminiSecretArn));
if (loginSecretArn) {
  // 1 つのシークレット（JSON）に 4 つのキーを入れておく。使わない方式のキーも、空の文字で入れておく（キーがないとタスクが起動しない）
  const login = sm.Secret.fromSecretCompleteArn(stack, 'LoginKeys', loginSecretArn);
  for (const k of ['LOGIN_GOOGLE_CLIENT_ID', 'LOGIN_GOOGLE_CLIENT_SECRET', 'LOGIN_MS_CLIENT_ID', 'LOGIN_MS_CLIENT_SECRET']) secrets[k] = ecs.Secret.fromSecretsManager(login, k);
}
if (connectSecretArn) {
  // 1 つのシークレット（JSON）に 5 つのキーを入れておく。使わない保存先のキーも、空の文字で入れておく（キーがないとタスクが起動しない）
  const connect = sm.Secret.fromSecretCompleteArn(stack, 'ConnectKeys', connectSecretArn);
  for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'MS_CLIENT_ID', 'MS_CLIENT_SECRET', 'CONNECT_KEY']) secrets[k] = ecs.Secret.fromSecretsManager(connect, k);
}

const service = new ecsp.ApplicationLoadBalancedFargateService(stack, 'App', {
  cluster: new ecs.Cluster(stack, 'Cluster', { vpc }),
  cpu: 512, memoryLimitMiB: 1024, desiredCount: Number(ctx('tasks', '1')),
  taskSubnets: { subnetType: ec2.SubnetType.PUBLIC }, assignPublicIp: true,
  publicLoadBalancer: true,
  protocol: certArn ? elbv2.ApplicationProtocol.HTTPS : elbv2.ApplicationProtocol.HTTP,
  certificate: certArn ? acm.Certificate.fromCertificateArn(stack, 'Cert', certArn) : undefined,
  redirectHTTP: !!certArn,
  runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.X86_64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
  taskImageOptions: {
    image: ecs.ContainerImage.fromAsset('..', { exclude:['aws','data','node_modules','tests','docs','infra','.env','.env.*'], platform: Platform.LINUX_AMD64 }),
    containerPort: 8080, environment, secrets,
    logDriver: ecs.LogDrivers.awsLogs({ streamPrefix: 'app', logRetention: logs.RetentionDays.THREE_MONTHS }),
  },
  circuitBreaker: { rollback: true }, minHealthyPercent: 100, healthCheckGracePeriod: Duration.seconds(90),
});
service.targetGroup.configureHealthCheck({ path: '/healthz', healthyHttpCodes: '200', interval: Duration.seconds(30) });
service.targetGroup.setAttribute('deregistration_delay.timeout_seconds', '30');
service.loadBalancer.setAttribute('idle_timeout.timeout_seconds', '120');   // 相談の答えを少しずつ流すため
db.connections.allowDefaultPortFrom(service.service, 'app to db');

new CfnOutput(stack, 'Url', { value: `${certArn ? 'https' : 'http'}://${service.loadBalancer.loadBalancerDnsName}/`, description: 'アプリの入口（独自ドメインを使うときは、この名前に向ける）' });
new CfnOutput(stack, 'DbSecretName', { value: db.secret!.secretName, description: 'DB の接続情報が入っているシークレット' });
