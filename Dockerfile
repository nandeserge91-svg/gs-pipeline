FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates openssl chromium fonts-liberation tini \
    && rm -rf /var/lib/apt/lists/*
ENV PUPPETEER_SKIP_DOWNLOAD=true WA_CHROME_PATH=/usr/bin/chromium WA_CONTAINER=true
WORKDIR /app
COPY package*.json ./
COPY prisma/ ./prisma/
RUN npm ci --include=dev --no-audit --no-fund && mkdir .wwebjs_auth && chown node:node .wwebjs_auth
COPY config/ ./config/
COPY routes/ ./routes/
COPY jobs/ ./jobs/
COPY middlewares/ ./middlewares/
COPY services/ ./services/
COPY utils/ ./utils/
COPY scripts/cleanup-old-attendance.js scripts/generate-daily-absences.js ./scripts/
COPY server.js ./
ENV NODE_ENV=production HOME=/home/node
USER node
# Le test de construction utilise une page vide, sans connexion WhatsApp.
RUN node -e "require('puppeteer').launch({executablePath:process.env.WA_CHROME_PATH,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']}).then(b=>b.close()).catch(e=>{console.error(e.message);process.exit(1)})"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && exec node server.js"]
