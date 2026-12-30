FROM node:26-slim
WORKDIR /app
RUN npm install --global pnpm@12.30.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server apps/server
COPY packages packages
RUN pnpm install --frozen-lockfile --filter "@ai-chat/server..."
ENV NODE_ENV=production PORT=80
WORKDIR /app/apps/server
CMD ["node", "--import", "tsx", "src/index.ts"]
