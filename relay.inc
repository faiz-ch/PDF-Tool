# Shared settings for the AI relay locations in nginx.conf.
proxy_ssl_server_name on;
proxy_set_header Host $up;
proxy_http_version 1.1;
proxy_set_header Origin "";
proxy_set_header Referer "";
proxy_set_header Cookie "";
proxy_set_header X-Forwarded-For "";
proxy_buffering off;
proxy_read_timeout 180s;
proxy_send_timeout 180s;
access_log off;
add_header Cache-Control "no-store" always;
