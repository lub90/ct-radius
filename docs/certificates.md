# Radius Server Certificate Generation

This guide explains how to create a custom Certificate Authority (CA) and a server certificate for Ct-Radius using FreeRADIUS. Please note that certificates are security-critical components. The following instructions offer general guidance but should always be adapted to your specific environment, requirements, and authentication mechanisms.

## 🛠️ Prerequisites

- FreeRADIUS is installed (e.g., under `/etc/freeradius/3.0/`), or Docker (see below: a Docker host for ct-radius usually has no FreeRADIUS of its own, and the ct-radius image empties its certificate folder)
- OpenSSL is available
- You have root privileges or use `sudo`

## 📁 Step 1: Adjust Configuration Files

FreeRADIUS provides sample configuration files for the certificates that you can customize:

Edit the following files located in `/etc/freeradius/3.0/certs/`:

- `ca.cnf` – for the Certificate Authority
- `server.cnf` – for the server certificate

In the `ca.cnf` file, enter your organization details, location, email, etc. Example:

```Ini
[certificate_authority]
countryName             = DE
stateOrProvinceName     = Baden-Württemberg
localityName            = Karlsruhe
organizationName        = "Example Church"
emailAddress            = admin@example-church.org
commonName              = "Example Church RADIUS CA"
```

If you intend to provide a Certificate Revocation List (CRL) for your CA, make sure to set the appropriate URL under `crlDistributionPoints`. For more information on CRLs and their purpose, see for example: [Wikipedia: Certificate Revocation List](https://en.wikipedia.org/wiki/Certificate_revocation_list).

In the `server.cnf` file, enter your server's details. Country, state and organization must be the same as in `ca.cnf` (the sample's `policy_match` requires it). Use a DNS-like name as `commonName`; the devices are configured to expect exactly this name (see [Configure the devices](#configure-the-devices)). It doesn't have to resolve in DNS:

```Ini
[server]
countryName             = DE
stateOrProvinceName     = Baden-Württemberg
localityName            = Karlsruhe
organizationName        = "Example Church"
emailAddress            = admin@example-church.org
commonName              = "radius.example-church.org"
```

To have the name in the certificate's subject alternative names too (which some devices compare instead of the `commonName`), uncomment `req_extensions = v3_req` in the `[ req ]` section of `server.cnf`, set `DNS.1` under `[alt_names]` to the same name and delete the `otherName.0` line below it.

**Set the validity period before you run `make`.** The FreeRADIUS sample files ship with `default_days = 60` in both files, so the certificates would expire after two months and every WiFi login would fail. Set `default_days` in the `[ CA_default ]` section, e.g. `3650` (ten years) in `ca.cnf` and `825` (about two years) in `server.cnf`; some devices refuse server certificates that are valid for longer. Note the expiry dates (`openssl x509 -noout -enddate -in server.pem`) and create a new server certificate with the same CA in time; devices that trust the CA accept the new one without changes. Similarly, use `default_crl_days` to define the validity of the CRL.

Additionally, it is strongly advised to protect your private keys for your ca and your certificate with a password. To do this, please set the `input_password` and `output_password` variables in both `.cnf` files according to the preferred password. Please use different passwords for the ca and the server certificate.

## 🔐 Step 2: Generate Certificates

Without FreeRADIUS on the host, use a throwaway container, started in your container's folder:

```bash
docker run --rm -it -v "$PWD:/out" ubuntu:24.04 bash -c 'apt-get update && apt-get install -y freeradius make && cd /etc/freeradius/3.0/certs && bash'
```

In it, edit `ca.cnf` and `server.cnf` (Step 1), run the `make` commands below, then copy the results with `cp ca.pem server.pem server.key /out/`. Keep `ca.key` somewhere safe, not in the container's folder. Note that `make` prints the key passwords on the screen.

With FreeRADIUS on the host, navigate to the certificate directory:

```
cd /etc/freeradius/3.0/certs
```

Then run the following commands:

```
make clean
make ca.pem
make server.pem
```

These commands create four files:

- `ca.pem` – your CA certificate, necessary for your RADIUS setup
- `server.pem` and `server.key` – your server certificate and private key, both necessary for your RADIUS setup
- `ca.key` – your CA's private key. Make sure to protect this file as best as you can. Somebody who might gain access to it, can issue new certificates in the name of your CA. This file should not be incorporated into your FreeRADIUS server at all!

Please be aware that if you have protected the private `server.key` file with a password (see Step 1, last paragraph), you need to provide this password within the `.env` file for your setup within the variable name `CT_RADIUS_PRIVATE_SERVER_KEY_PWD`. If you decided not to do this, be advised to restrict the access to your `server.key` file, e.g. through `chmod 600`.

## 📦 Step 3: Integrate Certificates into FreeRADIUS

If you're using a Docker container, ensure that `server.key`, `server.pem`, and `ca.pem` are properly mounted into the container according to your Docker Compose setup (see the [setup guide](./setup.md)).

If you're running FreeRADIUS with the Ct-Radius configuration outside of Docker, specify the certificate paths in the `/etc/freeradius/3.0/mods-enabled/eap` file:

```
tls-config tls-common {
  private_key_file = ${certdir}/server.key
  certificate_file = ${certdir}/server.pem
  ca_file = ${certdir}/ca.pem
}
```


Finally, without Docker, make sure that the freeradius user can access the three files, and only it can read the private key (with Docker, `set-permissions.sh` sets the rights):

```bash
cd /etc/freeradius/3.0/certs
chown freerad:freerad server.key server.pem ca.pem
chmod 600 server.key
chmod 644 server.pem ca.pem
```

## Configure the devices

The server presents its certificate, but only the devices decide whether to check it. A device that doesn't check it sends the login to any access point that copies your network name, and the attacker can try to crack the password from the MSCHAPv2 exchange. ct-radius can't enforce the check; configure every device (or tell your users how):

- **Install or select the CA:** the device must trust `ca.pem` (your CA, not the server certificate). Install it as a WiFi certificate (e.g. on Android under the security settings, "Install a certificate", "Wi-Fi certificate"; on Windows and macOS import it or distribute a WiFi profile) and select it as the CA certificate of the network. "Use system certificates" doesn't work with your own CA.
- **Set the domain / server name** to the certificate's `commonName` (or subject alternative name), e.g. `radius.example-church.org`. Android requires a domain when a CA is selected; on Windows set "Connect to these servers"; Apple devices ask to trust the certificate on the first connection, or take it from a configuration profile.
- **Never choose "Do not validate"** (or "Don't check"). The connection still works, but the protection is gone.

The other settings: EAP method PEAP, phase 2 authentication MSCHAPv2, identity the username (see [setup](./setup.md)).
