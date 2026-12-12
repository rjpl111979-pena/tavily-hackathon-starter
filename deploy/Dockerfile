# Miami Ready: the stdlib HTTP server + monitor, the dashboard and the prebuilt 3D app (sim/out).
# Build sim/out first (cd sim && npm ci && npm run build); the image does not run Node.
FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir anthropic tavily-python python-dotenv tzdata "mcp>=1.9" uvicorn
COPY miami_ready ./miami_ready
COPY sim/out ./sim/out
ENV PYTHONUNBUFFERED=1
EXPOSE 8787 8788
CMD ["python", "-m", "miami_ready.server", "--host", "0.0.0.0", "--port", "8787"]
