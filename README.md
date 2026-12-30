# ct-radius

## 📶 Manage your WiFi network through ChurchTools

**Have you ever dreamed of giving every member of your church their own personal WiFi/LAN credentials? ct-radius makes that dream a reality, providing secure, individual access without any extra hassle via ChurchTools.**

By running a modified FreeRADIUS server inside a Docker container, the project enables WPA Enterprise authentication for both WiFi and LAN networks using each person’s own ChurchTools login. Instead of sharing a single password across the entire community, every member can log in with their personal account, making access more secure and traceable. VLANs can be automatically assigned based on ChurchTools groups, so ministries, staff, musicians, or guest users can be separated into different network segments without manual configuration.

At its core, ct-radius integrates with the [ct-pass-store extension](https://github.com/wirsindcgks/ct-pass-store), which allows users to manage secondary passwords specifically for third‑party systems like RADIUS (ct-radius fetches them from the ct-pass-store backend as a registered machine client), ensuring that their main ChurchTools credentials remain safe while still enabling seamless network access.

Configuration of ct-radius is designed to be flexible and high‑level, so administrators can tailor the system to their community’s needs without diving into complex technical details. Through a simple JSON configuration file, you can define which groups from ChurchTools should have WiFi access, which VLANs (if any) they should be assigned to, or set defaults for users without explicit assignments. This means you can easily adapt ct-radius to different organizational structures: for example, assigning staff to a secure VLAN, volunteers to a limited VLAN, and guests to an internet‑only VLAN. In short, the configuration options give you the freedom to align your network access policies with the way your church community is organized.

Additionally, a ChurchTools extension (`extension/`, see [ct-guests](./docs/ct-guests.md)) allows your staff to easily add guest users to your WiFi for a limited amount of time or, for devices like a TV, permanently - all integrated directly into ChurchTools, with roles, a setup wizard, and printable access slips.


## 🧭 How it works

ct-radius runs as two Docker containers built from the same image:

- **`ct-radius-server`** runs FreeRADIUS. For each login FreeRADIUS starts a small Node program that looks the username up in the lists loaded from ChurchTools, gets the person's encrypted secondary password from the ct-pass-store backend (or the guest's password from the guest list), and answers with the password and the VLAN.
- **`ct-radius-refresh`** loads the usernames, group assignments and guests from ChurchTools every 15 minutes into a shared cache volume. A Docker healthcheck shows when the lists are too old, and `refresh-now.sh` loads them at once.

Member passwords need the [ct-pass-store](https://github.com/wirsindcgks/ct-pass-store) extension and its backend; guests need the ChurchTools extension in `extension/`. Details: [How the data is loaded](./docs/ct-groups.md#how-the-data-is-loaded).

How the parts work together and why: [architecture](./docs/architecture.md). What is protected and how: [threat model](./docs/threat-model/README.md).


## ✨ Features

- 🔐 **Personal WiFi/LAN credentials with ChurchTools login:** Each user authenticates with their own ChurchTools account, not a shared password. Through the [ct-pass-store extension](https://github.com/wirsindcgks/ct-pass-store), users create and manage a dedicated secondary password for third‑party systems like RADIUS - keeping their main ChurchTools password safe while enabling secure network access.

- 👥 **Deep ChurchTools integration:** Changes to roles, groups, or users (additions, removals, updates) take effect after a short delay (see [how long changes take](./docs/ct-groups.md#how-long-changes-take)). Once ct-radius is set up, access is automatically granted or revoked based on the user’s current ChurchTools groups - no manual syncing required.

- 🧩 **Default and group-based VLAN assignment:** Administrators define a set of groups for users that should have WiFi access. Furthermore, they can define default VLAN for general access or map specific ChurchTools groups to specialized VLANs if necessary. Users are placed into the right segment seamlessly, aligning network privileges with ministry, staff, or guest roles.

- 📡 **PEAP/MSCHAPv2 for broad compatibility and security:** Uses a modern, widely supported EAP method that works reliably across Windows, Android, iOS, macOS, and Linux. Credentials are protected within a secure TLS tunnel, offering strong, up-to-date security while remaining easy to deploy.

- 🔏 **Server certificate from your own CA:** The server presents a certificate from your own CA, so devices can verify the real network and not a spoofed access point. The check happens on the devices: they must trust your CA and expect the server's name, otherwise credentials can be harvested (see [Configure the devices](./docs/certificates.md#configure-the-devices)).

- 🪶 **Lightweight footprint & effortless deployment:** ct-radius runs in compact Docker containers with small resource needs. The image is built for amd64 and arm64, so low‑power hardware such as a Raspberry Pi is a target; a test on a real Raspberry Pi is still open. Whether deployed on a small edge device or integrated into an existing church server infrastructure, the setup process remains straightforward. Our [clear, step‑by‑step installation guide](./docs/setup.md) ensures administrators can get the system running quickly without deep RADIUS expertise.

- ⚡ **Local lists for fast, reliable logins:** To keep authentication snappy during peak times — especially when everyone logs in at the same time on a Sunday morning — ct-radius reloads usernames, group memberships and guests every 15 minutes and answers logins from these lists. This dramatically reduces load on both the ChurchTools API and your internet connection. Member passwords are not stored by ct-radius: they are fetched encrypted from the ct-pass-store backend at each login. The guest list, including the guests' passwords, is stored in a file readable by its owner only (see [Keep secrets out of logs and files](./docs/setup.md#keep-secrets-out-of-logs-and-files)). To speed up handovers between access points, FreeRADIUS keeps a login answer in memory for 15 minutes (see the [ct-groups documentation](./docs/ct-groups.md)).

- 🔀 **On-demand VLAN selection by username suffix:** Users can request a specific VLAN by appending `#VLAN_ID` to their username (e.g., `alice#30`). If permitted by the ChurchTools configuration, they are placed into that VLAN - ideal for roles like caretakers who occasionally need access to internal, non-internet networks while typically using the standard WiFi.

- 🧳 **Guest access via ChurchTools extension:** Admins or office staff (two roles: admins and WiFi managers) can issue time-limited or permanent WiFi credentials for seminar participants, guest speakers or devices without a ChurchTools person, print them as a slip or share them as text - granting the right level of access without compromising overall security. Directly from within ChurchTools. A setup wizard installs and migrates the extension. See [ct-guests](./docs/ct-guests.md#setup).

## 🧪 Testing

The test layers, what CI runs and what is run by hand: [docs/testing.md](./docs/testing.md).

## ⚙️ Setup

Setting up ct-radius requires a few steps, but is - in general - easy. Please follow the instructions [here](./docs/setup.md) to setup an individual instance of ct-radius for your church.

Upgrading an existing installation: see the [changelog](./CHANGELOG.md) and the [upgrade checklist](./docs/setup.md#upgrading-from-an-earlier-version).

## 🤝 Contribution

We welcome contributions of all kinds!  
If you’ve discovered a bug, have an idea for improvement, or already prepared a fix, feel free to get involved.  

You can reach out and share your feedback or code either through:  
- [GitHub issues](https://github.com/wirsindcgks/ct-radius/issues)  
- [ChurchTools Forum](https://forum.church.tools/user/lubl)  

Together we can make this project stronger.

### 🛠️ Development

Run `bash scripts/install-hooks.sh` once after cloning. It enables a pre-commit hook that runs [gitleaks](https://github.com/gitleaks/gitleaks) (secret patterns) and `scripts/check-private.mjs` (private terms; they are read from a local ct-pass-store checkout, see the header of that script) on every commit. Without these private sources (a local ct-pass-store checkout and `contract.local.json`) the hook stops. Contributors without them set `CT_PRIVATE_CHECK=skip` (e.g. `CT_PRIVATE_CHECK=skip git commit ...`): the check then warns and checks only the sources it can read and its built-in pattern (see [docs/testing.md](./docs/testing.md#the-credentials-file-contractlocaljson)).


## 🗺️ Roadmap and open work

Planned features and known open work are tracked as [GitHub issues](https://github.com/wirsindcgks/ct-radius/issues), for example:

- certificates from your own CA for ChurchTools and the ct-pass-store backend ([#1](https://github.com/wirsindcgks/ct-radius/issues/1)),
- a refresh button in the extension ([#3](https://github.com/wirsindcgks/ct-radius/issues/3)),
- notifications when the refresh fails ([#4](https://github.com/wirsindcgks/ct-radius/issues/4)).

Ideas under consideration:

- **Rich policy rules beyond groups:** VLAN assignment and access decisions based also on other ChurchTools attributes like user status or location.

All open work, including tests on real hardware and the release, is tracked as [GitHub issues](https://github.com/wirsindcgks/ct-radius/issues).


## 📜 License

This project is licensed under the [MIT License](https://opensource.org/licenses/MIT). See [LICENSE](LICENSE) file for further information.

## 🙌 Credits

Developed by Lukas with love for automation, SSO, and ChurchTools integration. Challenged, tested and companioned by Microsoft Copilot 🤝.