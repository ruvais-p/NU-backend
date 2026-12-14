FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
COPY . .
RUN npm run build
ENV NODE_ENV=production PORT=4000
EXPOSE 4000
CMD ["node","dist/demo.js"]
