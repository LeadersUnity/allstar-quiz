FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY questions.json ./
COPY images ./images
# Snapshot directory; mount persistent storage (e.g. EFS) here to keep scores across task replacements.
RUN mkdir data && chown node data
USER node
EXPOSE 3000
CMD ["node", "src/main.ts"]
