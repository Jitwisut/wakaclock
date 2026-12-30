FROM python:3.13-slim-bookworm
RUN install -d -m 0700 -o 65532 -g 65532 /state/data
COPY deployment/production/monitor.py /opt/monitor.py
USER 65532:65532
ENTRYPOINT ["python3","-I","-B","/opt/monitor.py"]
