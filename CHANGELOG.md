# Changelog

## 0.7.3 (2026-12-30)


### Bug Fixes

* **agent:** hide Microsoft Teams workflow links like the server does
* **agent:** running the installer again starts the new version (ENG-218)

## 0.7.2 (2026-12-30)


### Bug Fixes

* **agent:** bring the masking of sign-ins to the server's newest version
* **agent:** bring the masking of sign-ins to the server's newest version
* **agent:** build the single-file Linux programs on Node.js 22.24.0
* **agent:** ship a clean image, start on Kubernetes, and add the first gate file
* **agent:** start on Kubernetes, and hide sign-ins before a reason is cut
* **agent:** survive an HTML-encoded equals sign in a webhook address, and pin the masking to the server's
* **image:** drop npm and yarn from the agent image, pin its base and the Kubernetes version
* **image:** name the base's Node.js version, and the Kubernetes image by digest too

## 0.7.1 (2026-12-24)


### Bug Fixes

* **install:** the installer checks that the agent runs, and explains a machine without systemd (REA-1013)

## 0.7.0 (2026-12-24)


### Features

* **egress:** the poll carries how many targets the guard checked (REA-1013)

## 0.6.0 (2026-12-22)


### ⚠ BREAKING CHANGES

* **egress:** enforce the private-address rule by default (REA-1013)

### Features

* **egress:** enforce the private-address rule by default (REA-1013)

## 0.5.6 (2026-12-09)


### Bug Fixes

* **agent:** name the HTTP parser error on Node 24; gate reads fetched server files (REA-2031)

## 0.5.5 (2026-11-14)


### Bug Fixes

* **agent:** a corrupt gzip body fails that one check, never the agent (REA-1155)

## 0.5.4 (2026-11-12)


### Bug Fixes

* **release:** the mirror release attaches every artifact SHA256SUMS covers

## 0.5.3 (2026-11-09)


### Bug Fixes

* **ci:** retry tool downloads in the gate
* version the agent with release-please, so both builds report the release version
