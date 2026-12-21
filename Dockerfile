# Container image for running the attendance app on a cloud host (Render, Railway, Fly.io, a VPS...).
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt gunicorn
COPY . .
# Keep the database, photos and scans on a persistent disk mounted here.
ENV ATTENDANCE_DATA=/data PORT=8000
VOLUME /data
EXPOSE 8000
# One worker process (the built-in text scheduler must run only once), several threads for concurrent users.
CMD gunicorn --workers 1 --threads 8 --timeout 180 --bind 0.0.0.0:$PORT app:app
