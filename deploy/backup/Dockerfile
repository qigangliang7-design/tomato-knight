FROM postgres:17-alpine
RUN apk add --no-cache restic
COPY backup.sh /backup.sh
RUN chmod +x /backup.sh
ENTRYPOINT ["/backup.sh"]
