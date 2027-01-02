#lang racket/base

;; Portable #lang lsl Standard Library Include Fragments.
;; Strictly #lang racket/base so both native Racket CS and RacketScript ES6 JS execute it cleanly.

(require "strings.rkt"
         "design.rkt")

(provide
 stdlib-include-fragments
 lookup-stdlib-fragment
 stdlib-fragment-names)

(define terminal-include-fragment
  (string-append
   "The Terminal is a scenery.\n"
   "The description of Terminal is \"A desktop FileMaker, Card Spec, Live Web, and CRT Shell terminal for inspecting and editing this world's records and rules.\".\n"
   "Understand \"computer\" as Terminal.\n"
   "Understand \"crt\" as Terminal.\n"
   "Understand \"console\" as Terminal.\n"
   "Understand \"workbench\" as Terminal.\n"
   "Understand \"shell\" as Terminal.\n"
   "Instead of using Terminal: open screen \"form\".\n"
   "Instead of examining Terminal: open screen \"form\".\n"))

(define stdlib-include-fragments
  (append
   (list
    (cons "wiki"
          (string-append
           "A WikiPage is a kind of content.\n"
           "A WikiPage has a text called title and a unique slug called slug and a markdown called body and a boolean called published.\n"
           "A WikiPage is talkable.\n"
           "A TalkNote is a kind of content.\n"
           "A TalkNote has a text called target-slug and a text called author and a markdown called body and a text called created-at.\n"
           "Discussion relates one WikiPage to various TalkNotes.\n"
           "Carry out creating a WikiPage: create a WikiPage and say \"Added a new WikiPage to the archive.\".\n"
           "Carry out updating a WikiPage: record revision and say \"Saved new revision of [title of target].\".\n"
           "Carry out deleting a WikiPage: delete target and say \"Removed WikiPage from the archive.\".\n"
           "Carry out creating a TalkNote: create a TalkNote and say \"Added a note to the talk page.\".\n"
           "Carry out deleting a TalkNote: delete target and say \"Removed TalkNote from the talk page.\".\n"))
    (cons "corporate-site"
          (string-append
           "A Page is a kind of content.\n"
           "A Page has a text called title and a unique slug called slug and a markdown called body and a boolean called published.\n"
           "Carry out creating a Page: create a Page and say \"Added a new Page.\".\n"
           "Carry out updating a Page: record revision and say \"Saved new revision of [title of target].\".\n"
           "Carry out deleting a Page: delete target and say \"Removed Page.\".\n"
           "A Service is a kind of content.\n"
           "A Service has a text called title and a unique slug called slug and a text called summary and a text called price-note and a boolean called published.\n"
           "Carry out creating a Service: create a Service and say \"Added a new Service.\".\n"
           "Carry out updating a Service: record revision and say \"Saved new revision of [title of target].\".\n"
           "Carry out deleting a Service: delete target and say \"Removed Service.\".\n"))
    (cons "blog"
          (string-append
           "Default mode is \"browse\".\n"
           "Default scope is \"all\".\n"
           "A Post is a kind of content.\n"
           "A Post has a text called title and a unique slug called slug and a markdown called body and a date called published-on and a boolean called published.\n"
           "Carry out creating a Post: create a Post and say \"Published a new Post.\".\n"
           "Carry out updating a Post: record revision and say \"Saved new revision of [title of target].\".\n"
           "Carry out deleting a Post: delete target and say \"Removed Post.\".\n"))
    (cons "directory"
          (string-append
           "A Contact is a kind of person.\n"
           "A Contact has a text called name and a text called headline and a text called company and a text called website and a text called email.\n"
           "A WebPage is a kind of thing.\n"
           "A WebPage has a text called title and a text called url and a text called summary.\n"
           "Connection relates various Contacts to various Contacts.\n"
           "Carry out creating a Contact: create a Contact and say \"Added Contact to the directory.\".\n"
           "Carry out creating a WebPage: create a WebPage and say \"Indexed WebPage bookmark.\".\n"
           "Carry out deleting a Contact: delete target and say \"Removed Contact from the directory.\".\n"
           "Carry out deleting a WebPage: delete target and say \"Removed WebPage bookmark.\".\n"))
    (cons "adventure"
          (string-append
           "Default mode is \"adventure\".\n"
           "A KeyItem is a kind of thing.\n"
           "A KeyItem has a text called purpose.\n"
           "A Clue is a kind of thing.\n"
           "A Clue has a text called summary.\n"
           "Instead of using a KeyItem: set authenticated to true and say \"You use [name of target]. Access is now unlocked.\".\n"))
    (cons "auth"
          (string-append
           "The player starts not authenticated.\n"
           "To sign in: set authenticated to true and say \"Session authenticated.\".\n"
           "To sign out: set authenticated to false and say \"Signed out.\".\n"))
    (cons "passkey-auth"
          (string-append
           "The player starts not authenticated.\n"
           "To sign in: set authenticated to true and say \"Session authenticated.\".\n"
           "To sign out: set authenticated to false and say \"Signed out.\".\n"))
    (cons "crud"
          (string-append
           "To snapshot (item): record revision and say \"Saved revision of [name of item].\".\n"
           "To mark published (item): set item's published to true and record revision and say \"Published [name of item].\".\n"
           "To mark unpublished (item): set item's published to false and record revision and say \"Unpublished [name of item].\".\n"
           "To mark archived (item): set item's archived to true and record revision and say \"Archived [name of item].\".\n"))
    (cons "publishing"
          (string-append
           "A Post is a kind of content.\n"
           "A Post has a text called title and a unique slug called slug and a markdown called body and a boolean called published.\n"
           "A WikiPage is a kind of content.\n"
           "A WikiPage has a text called title and a unique slug called slug and a markdown called body and a boolean called published.\n"))
    (cons "terminal" terminal-include-fragment))
   design-include-fragments))

(define (lookup-stdlib-fragment name)
  (define entry (assoc name stdlib-include-fragments))
  (and entry (cdr entry)))

(define (stdlib-fragment-names)
  (safe-map car stdlib-include-fragments))
