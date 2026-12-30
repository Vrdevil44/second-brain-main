/* Guide pack: ten documentation categories, written for this tool in our own words.
 * Each guide is a list of sections. A section may carry `when` (identity models it applies to),
 * a `hint` (what to write) and a synthetic `example`. Nothing here is a real secret or a real client.
 * Adaptive: sections that do not fit the client are left out, and the editor stays free text. */
(() => {
  'use strict';
  const S = (h, hint, example, when) => ({ h, hint, example, when });
  const HDR = S('Header', 'Owner, version, last reviewed.', 'Owner: service desk lead. Version 1. Reviewed on the date shown in the revision.');
  const CATS = [
    { id: 'network', name: 'Network, DNS, DHCP, VPN', guides: [
      { id: 'net-overview', title: 'Network documentation', keys: ['network'], sections: [HDR,
        S('Internet and WAN', 'Each circuit: provider, type, speed, static addresses, who to call.', 'Primary fibre 500/500, provider support line in the contacts table. Backup cable 100/20.'),
        S('Addressing and VLANs', 'One row per VLAN: id, name, subnet, gateway, purpose.', 'VLAN 10 Staff 10.10.10.0/24, VLAN 20 Guests 10.10.20.0/24, VLAN 30 Devices 10.10.30.0/24.'),
        S('DNS and DHCP', 'Where each runs, scopes, reservations, forwarders.', 'DHCP on the server for staff, on the firewall for guests. Forwarders: two public resolvers.'),
        S('VPN', 'Type, who may connect, how access is granted, how it is tested.', 'Client VPN for staff with MFA. Site to site tunnel to the second office.'),
        S('Known risks', 'Single points of failure and planned fixes.', 'One switch carries all trunk links. Replacement quoted, not scheduled.')] }] },
    { id: 'servers', name: 'Servers and infrastructure', guides: [
      { id: 'srv-record', title: 'Server record', keys: ['server'], sections: [HDR,
        S('Role and host', 'What it does, physical or virtual, where it lives.', 'File and print server, virtual machine on the main host.', ['hybrid', 'on-prem']),
        S('Specs and OS', 'CPU, memory, disks, OS and patch channel.', '4 vCPU, 16 GB, 500 GB data disk, current server OS, monthly patch window.', ['hybrid', 'on-prem']),
        S('Services and dependencies', 'What breaks if it is down, what it needs to start.', 'Needs the domain controller and storage. Users lose shared drives if down.', ['hybrid', 'on-prem']),
        S('Cloud workloads', 'Subscriptions, resource groups, cost owner.', 'One subscription, small web app, cost owner is the practice manager.', ['cloud', 'hybrid']),
        S('Maintenance and recovery', 'Patch window, restore test date, warranty end.', 'Patches first Sunday. Last restore test noted in the backup record.')] }] },
    { id: 'netgear', name: 'Firewall, switch, wireless', guides: [
      { id: 'fw-record', title: 'Firewall record', keys: ['firewall'], sections: [HDR,
        S('Device and licence', 'Model, firmware, licence end, management address.', 'Edge firewall, firmware current, licence ends in the asset record.'),
        S('Interfaces and zones', 'Which port is which zone, with addresses.', 'Port 1 outside, port 2 staff, port 3 guests, port 4 devices.'),
        S('Rules that matter', 'Inbound allows, why each exists, who approved.', 'Inbound only for the VPN. Guests blocked from staff networks.'),
        S('Config backup', 'Where the exported config is kept and how often.', 'Weekly export stored with the vault pointer, not in this document.')] },
      { id: 'sw-wifi', title: 'Switches and wireless', keys: ['switch', 'wireless', 'wifi'], sections: [HDR,
        S('Switches', 'Model, location, uplinks, management address, port map link.', 'Core switch in comms cabinet, two uplinks to the firewall.'),
        S('Wireless', 'Controller or cloud account, SSIDs, which VLAN each maps to, AP locations.', 'Staff SSID to VLAN 10, guest SSID to VLAN 20, four access points.'),
        S('Cabling and labels', 'Cabinet layout and labelling scheme.', 'Patch panel A1 to A24, labels match the room numbers.')] }] },
    { id: 'identity', name: 'M365, AD, Entra, Intune', guides: [
      { id: 'm365', title: 'Microsoft 365 tenant', keys: ['microsoft 365', 'm365', 'tenant'], sections: [HDR,
        S('Tenant and domains', 'Verified domains, admin roles, break glass account owner.', 'Primary domain verified, two admin accounts, one emergency account held in the vault.', ['cloud', 'hybrid']),
        S('Licensing', 'Which licence types, how many, who gets what.', 'Standard business licences for staff, shared mailboxes unlicensed.', ['cloud', 'hybrid']),
        S('Conditional access and MFA', 'Policies in plain words, exclusions and why.', 'MFA required for everyone, legacy sign in blocked.', ['cloud', 'hybrid']),
        S('Devices and Intune', 'Enrolment method, compliance rules, update rings.', 'Autopilot for new laptops, encryption and a screen lock required.', ['cloud', 'hybrid']),
        S('Email security', 'SPF, DKIM, DMARC state and mail filtering.', 'SPF and DKIM on, DMARC at monitor stage, move to enforce when clean.', ['cloud', 'hybrid'])] },
      { id: 'ad', title: 'Active Directory and hybrid sync', keys: ['active directory', 'directory', 'identity'], sections: [HDR,
        S('Domain layout', 'Forest and domain names, functional level, controllers and sites.', 'One domain, two controllers, one site.', ['hybrid', 'on-prem']),
        S('Organisational units and groups', 'Structure and naming rules.', 'OUs by site then department. Groups prefixed by purpose.', ['hybrid', 'on-prem']),
        S('Sync to the cloud', 'Sync tool host, schedule, filtering, how to force a sync.', 'Sync host is the second controller. Runs every half hour.', ['hybrid']),
        S('Group policy', 'Policies that change behaviour, owner and last change.', 'Password and lockout policy, drive mapping, update settings.', ['hybrid', 'on-prem'])] }] },
    { id: 'assets', name: 'Assets', guides: [
      { id: 'asset-inv', title: 'IT asset inventory', keys: ['asset', 'inventory'], sections: [HDR,
        S('Register', 'One row per asset: tag, type, make and model, serial, owner, location, status.', 'LT-014, laptop, assigned to finance, in use.'),
        S('Lifecycle', 'Purchase date, warranty end, planned replacement.', 'Laptops replaced at four years.'),
        S('Software and licences', 'What is installed or subscribed, renewals, who approves.', 'Accounting package renews yearly, approver is the owner.'),
        S('Disposal', 'How data is wiped and recorded.', 'Wipe, certificate filed with the asset record.')] }] },
    { id: 'backup', name: 'Backup and disaster recovery', guides: [
      { id: 'backup-dr', title: 'Backup and disaster recovery', keys: ['backup', 'recovery'], sections: [HDR,
        S('What is protected', 'List each system, data set and mailbox group.', 'File server, mailboxes, line of business database.'),
        S('Method and schedule', 'Tool, frequency, retention, offsite or immutable copy.', 'Nightly image, 30 days kept, offsite copy weekly.'),
        S('Recovery targets', 'How much data loss and downtime is acceptable per system.', 'File server: lose at most one day, back within eight hours.'),
        S('Restore test', 'Last test date, result, who ran it.', 'Quarterly file level restore, last result recorded in the revision.'),
        S('Disaster steps', 'Order of recovery, who is called, decision points.', 'Firewall first, then identity, then file server, then apps.')] }] },
    { id: 'creds', name: 'Credentials and MFA (vault pointers)', guides: [
      { id: 'cred-map', title: 'Credentials and MFA map', keys: ['credential', 'password', 'mfa'], sections: [HDR,
        S('Rule', 'This page lists where a secret lives, never the secret.', 'Every row names the vault, the item and the owner.'),
        S('Pointers', 'One row per account class: purpose, vault, item name, rotation days.', 'Firewall admin, vault item named in the passwords tab, rotate every 180 days.'),
        S('MFA', 'Provider, who is enrolled, recovery steps.', 'Authenticator app for staff, hardware key for admins.'),
        S('Break glass', 'Who can open the emergency account and how that is logged.', 'Two named people, access is reviewed after each use.')] }] },
    { id: 'people', name: 'Onboarding and offboarding', guides: [
      { id: 'user-create', title: 'User creation and onboarding', keys: ['user creation', 'onboarding'], sections: [HDR,
        S('Before you start', 'Request form, approver, start date.', 'Manager approves in the ticket, start date confirmed.'),
        S('Create the account (cloud)', 'Steps in the admin portal, licence, groups, mailbox.', 'Create user, assign licence, add to department group.', ['cloud']),
        S('Create the account (hybrid)', 'Create in the directory, wait for sync, then licence.', 'Create in the directory, force a sync, then license in the portal.', ['hybrid']),
        S('Create the account (on premises)', 'Directory account, mailbox on the mail server, home folder.', 'Create in the directory, add mailbox, create home share.', ['on-prem']),
        S('MFA and devices', 'Enrol MFA, assign and enrol the device.', 'Enrol on first sign in with the user present.'),
        S('Handoff and check', 'Welcome note, training, confirm they can sign in.', 'User signs in, opens mail, reaches shared drive.')] },
      { id: 'user-leave', title: 'User offboarding', keys: ['offboarding', 'revocation'], sections: [HDR,
        S('Immediate actions', 'Block sign in, revoke sessions, reset MFA.', 'Block sign in and revoke sessions at the agreed time.'),
        S('Mail and data', 'Convert or forward mailbox, hand over files, retention.', 'Mailbox shared with the manager for 30 days.'),
        S('Licences and groups', 'Remove licences and group access, reclaim seats.', 'Licence returned to the pool after retention.'),
        S('Equipment', 'Collect and wipe devices, update the asset register.', 'Laptop collected, wiped, status set to spare.'),
        S('Final check', 'Confirm nothing is left active.', 'Sign in logs show no activity after the cut off.')] }] },
    { id: 'sop', name: 'SOPs and knowledge base', guides: [
      { id: 'sop', title: 'Standard operating procedure', keys: ['sop', 'procedure', 'knowledge'], sections: [HDR,
        S('Purpose and scope', 'What this covers and what it does not.', 'How to reset a locked user safely.'),
        S('Before you start', 'Access, tools, approvals.', 'Admin portal access, identity check done.'),
        S('Steps', 'Numbered, one action each, with the expected result.', '1. Verify the caller. 2. Unlock. 3. Confirm sign in.'),
        S('Verify and roll back', 'How to prove it worked, how to undo.', 'User signs in. Undo by re-locking the account.')] },
      { id: 'incident', title: 'Incident report', keys: ['incident'], sections: [HDR,
        S('Summary', 'What happened in two lines.', 'Email delivery delayed for most of a morning.'),
        S('Impact and timeline', 'Who was affected, key times.', 'All staff, from first report to fix in order of events.'),
        S('Cause and fix', 'Root cause and what resolved it.', 'A full queue cleared after a connector change.'),
        S('Prevent a repeat', 'Actions with owners and dates.', 'Add a queue alert, owner is the service desk lead.')] }] },
    { id: 'gov', name: 'Client documentation and governance', guides: [
      { id: 'client-env', title: 'Client environment overview', keys: ['client environment', 'overview', 'profile'], sections: [HDR,
        S('Contacts', 'Primary, technical, billing, escalation.', 'Owner is the primary, practice manager is the technical contact.'),
        S('Locations', 'Sites, addresses, who is on site.', 'One office, six staff.'),
        S('Platforms', 'Identity model, cloud and on premises systems.', 'Hybrid identity, mail in the cloud, file server on site.'),
        S('Security stack', 'Endpoint, mail, MFA, awareness training.', 'Managed endpoint protection, mail filtering, MFA for all.'),
        S('Vendors', 'Who supplies what, contract end, contact.', 'Internet provider and line of business software vendor.'),
        S('Risks and review', 'Known gaps, next review date.', 'No second internet link yet. Review each quarter.')] }] }
  ];

  function pick(doc) {
    const t = ((doc && doc.title) || '').toLowerCase();
    for (const c of CATS) for (const g of c.guides) if (g.keys.some((k) => t.includes(k))) return { cat: c, guide: g };
    return { cat: CATS[9], guide: CATS[9].guides[0] };
  }
  /* Markdown skeleton for a document, trimmed to the client's identity model. */
  function skeleton(doc, identityModel) {
    const { guide } = pick(doc);
    const parts = ['# ' + ((doc && doc.title) || guide.title), '_Synthetic example text. Replace with this client\'s facts, then save a revision._', ''];
    for (const s of guide.sections) {
      if (s.when && identityModel && !s.when.includes(identityModel)) continue;
      parts.push('## ' + s.h, '_' + s.hint + '_', '', s.example, '');
    }
    return parts.join('\n');
  }
  window.DOC_PACK = { categories: CATS, pick, skeleton, standard: 'Own-words structure following the ten categories of the IT documentation guide pack.' };
})();
