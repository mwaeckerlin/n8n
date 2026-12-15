# pytest with Playwright and Chromium, run as an unprivileged user
FROM python:slim
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
# pip installs as root into the image, which python:slim lets it warn about
ENV PIP_ROOT_USER_ACTION=ignore
WORKDIR /tests
# the node of playwright's driver needs libatomic, which python:slim does not carry
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
RUN playwright install --with-deps chromium
RUN useradd --create-home tester
# the volume state takes the owner of this directory
RUN mkdir /state && chown tester:tester /state
COPY conftest.py test_*.py ./
USER tester
CMD ["pytest", "-v", "--tb=short", "-W", "error", "-p", "no:cacheprovider"]
