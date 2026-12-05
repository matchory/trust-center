# Security policy

## Reporting a vulnerability

Report it privately through GitHub:
**[Report a vulnerability](https://github.com/matchory/trust-center/security/advisories/new)**.
Please do not open a public issue, discussion or pull request for it.

A useful report says which version or commit is affected, how to reproduce the problem, and what an
attacker gains. A proof of concept against your own deployment is welcome; please do not test
against a deployment someone else operates.

We will work out a fix and a disclosure date with you in the advisory, and credit you in it unless
you would rather not be named.

## What is in scope

This repository's code and the container images published from it at
`ghcr.io/matchory/trust-center`.

A trust center somebody else runs is operated by them, including its configuration, its identity
provider and its content. Report a problem with a particular deployment to its operator, unless the
cause is in this code.

## Supported versions

Until 1.0, fixes are released only for the newest release. Upgrading is described in
[`docs/self-hosting.md`](./docs/self-hosting.md#7-upgrading).

## Verifying an image

Every release image carries a build provenance attestation. To check that an image was built from
this repository by its release workflow:

```sh
gh attestation verify oci://ghcr.io/matchory/trust-center:<version> --repo matchory/trust-center
```
