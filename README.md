# School Management System (Bilingual BN / EN)

A single-school management web application built with React, Vite, TypeScript, Tailwind CSS, Firebase (Auth + Firestore), Cloudinary, and Cloudflare Pages Functions + KV.

## Features

- Public School Portal (hero banners, notices, teacher & staff directory, public digital library)
- Role-based Workspace (Super Admin, School Admin, Head Teacher, Teacher, Accountant, Receptionist, Student, Parent, Scanner)
- QR Code Attendance Scanner with offline IndexedDB sync
- Daily Subject Evaluation, Exams & Marksheets, Student Fees & Cashbook Ledger
- Multi-channel Alerts (WhatsApp Cloud API, Facebook Messenger Webhook & Graph API, Web Push)
- Super Admin System Configuration Management (Firebase, Cloudinary, Cloudflare status & KV config)

## Deployment (Zero-Terminal GitHub + Cloudflare Pages)

See [CLOUDFLARE_DEPLOY.md](./CLOUDFLARE_DEPLOY.md) for full beginner-friendly drag-and-drop deployment instructions.

- **Build command:** `npm run build`
- **Build output directory:** `dist`
- **Required Cloudflare Production Secret:** `SUPER_ADMIN_EMAIL`
- **Required Cloudflare KV Binding:** `SCHOOL_KV`
- **Initial Firebase Setup:** Set `FIREBASE_CONFIG_JSON` in Cloudflare Pages Environment Variables before first login.
