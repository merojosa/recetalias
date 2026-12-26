import * as pulumi from '@pulumi/pulumi';
import * as aws from '@pulumi/aws';
import * as synced_folder from '@pulumi/synced-folder';
import * as command from '@pulumi/command';

const config = new pulumi.Config();
const path = config.get('path') || './www';
const indexDocument = config.get('indexDocument') || 'index.html';
const errorDocument = config.get('errorDocument') || 'error.html';
const domainName = 'recetalias.com';
const subdomainName = `www.${domainName}`;

// Fail before touching anything if the recipe editor login is not configured
const requireEnv = (name: string): string => {
	const value = process.env[name];
	if (!value) throw new Error(`Missing ${name}. See "Recipe editor" in README.md`);
	return value;
};
const cmsGithubClientId = requireEnv('CMS_GITHUB_CLIENT_ID');
const cmsGithubClientSecret = pulumi.secret(requireEnv('CMS_GITHUB_CLIENT_SECRET'));

// ACM certificate for the domain
const certificate = new aws.acm.Certificate('certificate', {
	domainName: domainName,
	subjectAlternativeNames: [subdomainName],
	validationMethod: 'DNS'
});

const certificateValidation = new aws.acm.CertificateValidation('certificate-validation', {
	certificateArn: certificate.arn
});

// Create an S3 bucket and configure it as a website.
const bucket = new aws.s3.Bucket('bucket');

const bucketWebsite = new aws.s3.BucketWebsiteConfiguration('bucketWebsite', {
	bucket: bucket.bucket,
	indexDocument: { suffix: indexDocument },
	errorDocument: { key: errorDocument }
});

// Ownership controls for the new S3 bucket
const ownershipControls = new aws.s3.BucketOwnershipControls('ownership-controls', {
	bucket: bucket.bucket,
	rule: {
		objectOwnership: 'ObjectWriter'
	}
});

// Public ACL block on the new S3 bucket
const publicAccessBlock = new aws.s3.BucketPublicAccessBlock('public-access-block', {
	bucket: bucket.bucket,
	blockPublicAcls: false
});

// CloudFront Function to append .html to paths without extensions
const urlRewriteFunction = new aws.cloudfront.Function('url-rewrite-function', {
	runtime: 'cloudfront-js-2.0',
	code: `function handler(event) {
	var request = event.request;
	var uri = request.uri;
	
	// Check if URI ends with '/'
	if (uri.endsWith('/')) {
		request.uri += 'index.html';
	}
	// Check if URI has no file extension
	else if (!uri.includes('.')) {
		request.uri += '.html';
	}
	
	return request;
}`
});

// Login for the recipe editor, served by CloudFront under /api/auth
const cmsAuthRole = new aws.iam.Role('cms-auth-role', {
	assumeRolePolicy: aws.iam.assumeRolePolicyForPrincipal({ Service: 'lambda.amazonaws.com' })
});

new aws.iam.RolePolicyAttachment('cms-auth-logs', {
	role: cmsAuthRole.name,
	policyArn: aws.iam.ManagedPolicy.AWSLambdaBasicExecutionRole
});

const cmsAuthFunction = new aws.lambda.Function('cms-auth', {
	runtime: aws.lambda.Runtime.NodeJS24dX,
	handler: 'index.handler',
	role: cmsAuthRole.arn,
	timeout: 10,
	code: new pulumi.asset.FileArchive('./cms-auth'),
	environment: {
		variables: {
			SITE_URL: `https://${domainName}`,
			CMS_GITHUB_CLIENT_ID: cmsGithubClientId,
			CMS_GITHUB_CLIENT_SECRET: cmsGithubClientSecret
		}
	}
});

const cmsAuthUrl = new aws.lambda.FunctionUrl('cms-auth-url', {
	functionName: cmsAuthFunction.name,
	authorizationType: 'AWS_IAM'
});

const cmsAuthAccessControl = new aws.cloudfront.OriginAccessControl('cms-auth-access-control', {
	originAccessControlOriginType: 'lambda',
	signingBehavior: 'always',
	signingProtocol: 'sigv4'
});

const cdn = new aws.cloudfront.Distribution(
	'cdn',
	{
		enabled: true,
		aliases: [domainName, subdomainName],
		origins: [
			{
				originId: bucket.arn,
				domainName: bucketWebsite.websiteEndpoint,
				customOriginConfig: {
					originProtocolPolicy: 'http-only',
					httpPort: 80,
					httpsPort: 443,
					originSslProtocols: ['TLSv1.2']
				}
			},
			{
				originId: 'cms-auth',
				domainName: cmsAuthUrl.functionUrl.apply((url) => new URL(url).hostname),
				originAccessControlId: cmsAuthAccessControl.id,
				customOriginConfig: {
					originProtocolPolicy: 'https-only',
					httpPort: 80,
					httpsPort: 443,
					originSslProtocols: ['TLSv1.2']
				}
			}
		],
		orderedCacheBehaviors: [
			{
				pathPattern: '/api/auth*',
				targetOriginId: 'cms-auth',
				viewerProtocolPolicy: 'redirect-to-https',
				allowedMethods: ['GET', 'HEAD'],
				cachedMethods: ['GET', 'HEAD'],
				cachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad', // Managed-CachingDisabled
				originRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac' // Managed-AllViewerExceptHostHeader
			}
		],
		defaultCacheBehavior: {
			targetOriginId: bucket.arn,
			viewerProtocolPolicy: 'redirect-to-https',
			allowedMethods: ['GET', 'HEAD', 'OPTIONS'],
			cachedMethods: ['GET', 'HEAD', 'OPTIONS'],
			defaultTtl: 600,
			maxTtl: 600,
			minTtl: 600,
			forwardedValues: {
				queryString: true,
				cookies: {
					forward: 'all'
				}
			},
			functionAssociations: [
				{
					eventType: 'viewer-request',
					functionArn: urlRewriteFunction.arn
				}
			]
		},
		priceClass: 'PriceClass_100',
		customErrorResponses: [
			{
				errorCode: 403,
				responseCode: 404,
				responsePagePath: '/404.html'
			},
			{
				errorCode: 404,
				responseCode: 404,
				responsePagePath: '/404.html'
			}
		],
		restrictions: {
			geoRestriction: {
				restrictionType: 'none'
			}
		},
		viewerCertificate: {
			acmCertificateArn: certificate.arn,
			sslSupportMethod: 'sni-only',
			minimumProtocolVersion: 'TLSv1.2_2021'
		}
	},
	{ dependsOn: [certificateValidation] } // Let's wait for DNS validation to complete
);

// Only our CloudFront distribution can call the login function. AWS requires both permissions.
const cmsAuthPermissions = [
	new aws.lambda.Permission('cms-auth-invoke-url', {
		function: cmsAuthFunction.name,
		action: 'lambda:InvokeFunctionUrl',
		principal: 'cloudfront.amazonaws.com',
		sourceArn: cdn.arn,
		functionUrlAuthType: 'AWS_IAM'
	}),
	new aws.lambda.Permission('cms-auth-invoke', {
		function: cmsAuthFunction.name,
		action: 'lambda:InvokeFunction',
		principal: 'cloudfront.amazonaws.com',
		sourceArn: cdn.arn,
		invokedViaFunctionUrl: true
	})
];

// Use a synced folder to manage the files of the website.
// It goes after the login so the editor is never published without a working login.
const bucketFolder = new synced_folder.S3BucketFolder(
	'bucket-folder',
	{
		path: path,
		bucketName: bucket.bucket,
		acl: 'public-read'
	},
	{ dependsOn: [ownershipControls, publicAccessBlock, ...cmsAuthPermissions] }
);

new command.local.Command(
	'invalidate-cache',
	{
		create: pulumi.interpolate`aws cloudfront create-invalidation --distribution-id ${cdn.id} --paths "/*"`,
		triggers: [Date.now()]
	},
	{ dependsOn: [bucketFolder, cdn] }
);

// Outputs:
export const websiteURL = pulumi.interpolate`https://${domainName}`;
