#lang lsl

Title is "Tiny LinkedIn".
Subtitle is "Tiny LinkedIn — Contacts, WebPages & CV Directory".
Intro is "Welcome to Tiny LinkedIn. Browse /lobby, /rolodex, and /cv, or consult The Yellow Pages to inspect contacts, webpages, and CV experiences.".
Default mode is "browse".
Default scope is "all".
Theme is "sci".
Map title is "Yellow Pages".
Soundtrack is "pina-colada-cove".
Status shows Contact and Experience.

Include "terminal".

# Domain Models & Properties
A Contact is a kind of person.
A Contact has a required text called name and a text called headline and a text called company and a text called website and a text called email and a text called photo.

A WebPage is a kind of thing.
A WebPage has a text called title and a text called url and a text called summary.

An Experience is a kind of thing.
An Experience has a text called role and a text called company and a number called years and a text called skills.

# Relations
Connection relates various Contacts to various Contacts.
Endorsement relates one Contact to various Experiences.

# Rooms & Routes
Networking Lobby is a room at "/lobby".
The description of Networking Lobby is "A bright atrium with a directory board, business card rack, and links to the Contact Rolodex and CV Studio.".
The backdrop of Networking Lobby is "lobby.svg".
The visual prompt of Networking Lobby is "Retro-modern 1980s neon atrium with directory board and business card rack, clean sci-fi illustration.".
The exit east of Networking Lobby is at 87, 34 size 11 by 40.
The exit north of Networking Lobby is at 42, 12 size 16 by 16.

Contact Rolodex is a room at "/rolodex".
Contact Rolodex is east of Networking Lobby.
The description of Contact Rolodex is "An indexed directory room filled with developer profiles, company cards, and technical webpages.".
The backdrop of Contact Rolodex is "rolodex.svg".
The visual prompt of Contact Rolodex is "Indexed desktop rolodex room with crisp profile cards and terminal screens, clean sci-fi illustration.".
The exit west of Contact Rolodex is at 3, 34 size 11 by 40.

CV Studio is a room at "/cv".
CV Studio is north of Networking Lobby.
The description of CV Studio is "A quiet portfolio studio displaying career milestones, engineering roles, and endorsed technical skills.".
The backdrop of CV Studio is "cv.svg".
The visual prompt of CV Studio is "Minimalist career portfolio studio with illuminated timeline plaques, clean sci-fi illustration.".
The exit south of CV Studio is at 42, 84 size 16 by 14.

# Initial Things & Hotspots
The Yellow Pages is a map in Networking Lobby.
The description of The Yellow Pages is "Directory index: /lobby (Networking Lobby), /rolodex (Contact Rolodex, east), and /cv (CV Studio, north). Portal links: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar), [Blog & Wiki](lsl://world/blog-wiki/site), [Chirper](lsl://world/chirper/chirps), and [RSS Reader](lsl://world/rss-reader/inbox).".
The hotspot of The Yellow Pages is at 14, 58 size 14 by 14.

Lighter Fluid is a thing in Networking Lobby.
The description of Lighter Fluid is "A pocket flask of Lefty's Lighter Fluid returning straight to [Lefty's CRUD Bar](lsl://world/leftys-bar/bar).".
The hotspot of Lighter Fluid is at 44, 74 size 10 by 12.

Elena Vance is a Contact in Contact Rolodex with name "Elena Vance" and headline "SQLite FTS5 Engineer" and company "EdgeDB Studio" and website "https://vance.example.dev" and email "elena@vance.example.dev".
The description of Elena Vance is "A database systems engineer tuning SQLite FTS5 indexes and edge storage.".
The hotspot of Elena Vance is at 24, 36 size 16 by 30.

Marcus Cole is a Contact in Contact Rolodex with name "Marcus Cole" and headline "WASM Runtime Architect" and company "RacketScript Labs" and website "https://cole.example.dev" and email "marcus@cole.example.dev".
The description of Marcus Cole is "A systems developer building Racket compiler backends for browser WASM hosts.".
The hotspot of Marcus Cole is at 54, 36 size 16 by 30.

Grace Hopper is a Contact in Networking Lobby with name "Grace Hopper" and headline "Compiler Pioneer" and company "Cobol Works" and website "https://hopper.example.org" and email "grace@hopper.example.org".
The description of Grace Hopper is "A pioneering compiler architect discussing linker toolchains and portable grammars.".
The hotspot of Grace Hopper is at 42, 34 size 16 by 30.

Racket Manifesto is a WebPage in Networking Lobby with title "Racket Language Workbench" and url "https://racket-lang.org" and summary "Macro-extensible compiler toolkit targeting native CS and WASM. Cross-world links: [Lefty's CRUD Bar](lsl://world/leftys-bar/bar), [Blog & Wiki](lsl://world/blog-wiki/site), [Chirper](lsl://world/chirper/chirps), and [RSS Reader](lsl://world/rss-reader/inbox).".
The description of Racket Manifesto is "A bookmarked engineering essay on Racket macros, DSL compilers, and WASM targets. Visit [Lefty's CRUD Bar](lsl://world/leftys-bar/bar) or [Blog & Wiki](lsl://world/blog-wiki/site).".
The hotspot of Racket Manifesto is at 68, 32 size 14 by 14.

WASM Notes is a WebPage in Networking Lobby with title "WASM Browser Sandbox" and url "https://wasm.example.dev" and summary "Portable RacketScript ES6 and WASM execution notes.".
The description of WASM Notes is "Technical bookmark detailing browser WASM sandboxes and client-side runtimes.".
The hotspot of WASM Notes is at 68, 66 size 14 by 14.

SQLite Reference is a WebPage in Contact Rolodex with title "Embedded SQLite FTS5 Guide" and url "https://sqlite.example.dev" and summary "Zero-config full-text search index inside SQLite.".
The description of SQLite Reference is "Pocket manual covering SQLite virtual tables, FTS5 ranking, and query syntax.".
The hotspot of SQLite Reference is at 74, 58 size 14 by 14.

Compiler Lead is an Experience in CV Studio with role "Staff Compiler Engineer" and company "RacketScript Labs" and years 6 and skills "Racket, Compiler, WASM, AST".
The description of Compiler Lead is "Six years shipping Racket DSL compilers and WASM runtime pipelines.".
The hotspot of Compiler Lead is at 26, 48 size 16 by 16.

Database Maintainer is an Experience in CV Studio with role "Core Storage Engineer" and company "EdgeDB Studio" and years 4 and skills "SQLite, FTS5, D1, Schema".
The description of Database Maintainer is "Four years maintaining SQLite FTS5 full-text search and edge migrations.".
The hotspot of Database Maintainer is at 58, 48 size 16 by 16.

# Player Initial State
The player starts in Networking Lobby.
The player starts authenticated.
The player starts owner.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Allow anyone to read Contact, WebPage, and Experience.
Allow users to create Contact, WebPage, and Experience.
Allow owners, editors, and admins to update and delete Contact.
Allow owners, editors, and admins to update and delete WebPage.
Allow owners, editors, and admins to update and delete Experience.
Instead of using Lighter Fluid: teleport to world "leftys-bar" at "/bar" and say "You dab a drop of Lighter Fluid on your business card and step back into Lefty's Bar.".
Instead of using The Yellow Pages: say "Directory routes: /lobby (Networking Lobby), /rolodex (Contact Rolodex, east), /cv (CV Studio, north).".
Carry out creating a Contact: create a Contact and say "Added Contact to the directory.".
Carry out creating a WebPage: create a WebPage and say "Indexed WebPage bookmark.".
Carry out creating an Experience: create an Experience and say "Recorded Experience on the CV.".
Carry out deleting a Contact: delete target and say "Removed Contact from the directory.".
Carry out deleting a WebPage: delete target and say "Removed WebPage bookmark.".
Carry out deleting an Experience: delete target and say "Removed Experience from the CV.".
Report examining a Contact: say "Contact profile verified (name, headline, company, website, email).".
Report examining an Experience: say "Experience entry verified (role, company, years, skills).".
