# Recetalias

## About

Recetalias is a food recipes website curated by Natalia Díaz and developed by Jose Andrés Mejías. This repository contains both the website’s source code and the recipe content.

A key aspect of the architecture is its use of Git as a backend, instead of a traditional relational database. This approach allows the site to remain fully static, significantly reducing infrastructure complexity and operational costs.

Please note that we do not accept pull requests for new recipes. Contributions are welcome only for code-related improvements or fixes.

## Tech Stack

- **Framework**: [SvelteKit](https://kit.svelte.dev/) with [Svelte 5](https://svelte.dev/) (using runes)
- **Styling**: [TailwindCSS v4](https://tailwindcss.com/)
- **UI Components**: [shadcn-svelte](https://www.shadcn-svelte.com/)
- **Validation**: [Valibot](https://valibot.dev/)
- **Content Management**: [Decap CMS](https://decapcms.org/)
- **Type Checking**: TypeScript (strict mode)

## Prerequisites

- [Node.js](https://nodejs.org/) (v18 or higher recommended)
- [pnpm](https://pnpm.io/)

## Getting Started

### Installation

Install dependencies:

```sh
pnpm install
```

### Development

Start the development server:

```sh
pnpm dev
```

The app will be available at `http://localhost:5173` (or the next available port).

### Decap CMS Local Development

To run Decap CMS with a local backend for content management:

```sh
pnpm decap:local
```

This starts a local server that allows you to test CMS functionality without deploying.

## Recipe editor

Recipes are edited at <https://recetalias.com/admin/> (keep the final `/`). [Decap CMS](https://decapcms.org/) runs in the browser and commits straight to GitHub with the editor's own account.

```
Editor (/admin/) → "Iniciar sesión con GitHub" → GitHub → /api/auth (AWS Lambda) → Editor → commit to main → CI deploys
```

GitHub needs a client secret to finish a login, and a static site cannot keep one. `infra/cms-auth/index.mjs` only does that step. It stores nothing and never sees a password.

### Setup (once, before the first deploy)

1. [Register a GitHub App](https://github.com/settings/apps/new):
   - **Homepage URL**: `https://recetalias.com`
   - **Callback URL**: `https://recetalias.com/api/auth/callback`
   - **Expire user authorization tokens**: on
   - **Webhook → Active**: off
   - **Repository permissions → Contents**: Read and write
   - **Where can this GitHub App be installed?**: _Any account_. With _Only on this account_, nobody but the owner can log in. This does not give strangers access: they also need write access to this repository.
2. Generate a client secret, then **Install App** on your account for the `recetalias` repository only.
3. Save the client ID and secret as the [Actions secrets](https://github.com/merojosa/recetalias/settings/secrets/actions) `CMS_GITHUB_CLIENT_ID` and `CMS_GITHUB_CLIENT_SECRET` (and in `.env` for local deploys).
4. Make sure the AWS role used by CI can manage Lambda functions, IAM roles (including `iam:PassRole`) and CloudFront origin access controls.

Without these values the deploy stops before changing anything.

### Adding or removing an editor

Add or remove them as a [collaborator](https://github.com/merojosa/recetalias/settings/access). To cut off access immediately, that is all you need to do.

### Guía para Natalia

1. **Solo la primera vez**: cree una cuenta gratuita en [GitHub](https://github.com/signup) y acepte la invitación que le llega por correo.
2. Entre a <https://recetalias.com/admin/> y presione **Iniciar sesión con GitHub**. La primera vez, GitHub le pide autorizar la aplicación.
3. Edite la receta y presione **Publicar → Publicar ahora**. El sitio se actualiza solo en unos minutos.

La sesión dura 8 horas. Si el editor muestra un error al guardar después de mucho tiempo abierto, recargue la página y vuelva a iniciar sesión.

## Deployment

Check `.env.example` to set environment variables to deploy the project.

The project will use `AWS_PROFILE` from `.env` to deploy everything. You need to execute `pnpm sso` to refresh the credentials (again, it will use `AWS_PROFILE`).

Since the domain is managed by an external domain registrar, we just create an AWS certification and it will wait until is validated. The www forwading is handled by the external registrar as well.

### Set up AWS profile

```
aws configure --profile $AWS_PROFILE
aws configure sso --profile $AWS_PROFILE
```

## Known issues

- If Pulumi throws an error related to an expired token or credentials, first execute `pnpm sso`. If this doesn't work, you might want to delete `~/.aws/credentials` and try again.
