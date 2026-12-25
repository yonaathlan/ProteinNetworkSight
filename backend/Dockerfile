# syntax=docker/dockerfile:1

FROM python:3.11-slim-bookworm

WORKDIR /python-docker
RUN apt-get update \
    && apt-get install -y --no-install-recommends libpq-dev gcc \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt requirements.txt
RUN --mount=type=cache,target=/root/.cache/pip \
    pip3 install -r requirements.txt

COPY . .
EXPOSE 5000
CMD [ "python", "./routes.py"]