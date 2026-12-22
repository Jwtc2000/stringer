# stringer-scanner: watches trunk-recorder's recordings, transcribes them
# with speech-to-text, and serves the feed STRINGER reads. Works on amd64 (a PC)
# and arm64 (Raspberry Pi 4/5 with a 64-bit OS).
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/models

WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY stringer_scanner ./stringer_scanner

# Run as an unprivileged user; /data holds recordings + the SQLite db,
# /models caches the downloaded speech model between restarts.
RUN useradd --uid 1000 --create-home scanner && mkdir -p /data /models && chown scanner /data /models
USER scanner

EXPOSE 8788
ENV SCANNER_HOST=0.0.0.0
HEALTHCHECK --interval=60s --timeout=5s CMD python -c "import urllib.request,sys; urllib.request.urlopen('http://127.0.0.1:8788/scanner/health', timeout=4)" || exit 1
ENTRYPOINT ["python", "-m", "stringer_scanner"]
CMD ["run"]
