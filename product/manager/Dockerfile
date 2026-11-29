FROM python:3.12-slim

RUN pip install --no-cache-dir aiohttp docker

WORKDIR /app
COPY . /app

EXPOSE 8080 8091
CMD ["python", "app.py"]
