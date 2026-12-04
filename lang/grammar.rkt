#lang brag

program: stmt*

@stmt: title-stmt
     | intro-stmt
     | kind-decl
     | has-decl
     | relation-decl
     | room-decl
     | room-exit-decl
     | prop-assign-stmt
     | hotspot-stmt
     | thing-decl
     | player-start-room
     | player-start-flag
     | rule-stmt

@the-article: /THE_CAP | /THE
@indef-cap: /A_CAP | /AN_CAP
@indef-low: /A | /AN

name: WORD+
ref-name: the-article name | name
@literal: STRING | NUMBER | BOOL

title-stmt: /TITLE /IS STRING /DOT
intro-stmt: /INTRO /IS STRING /DOT

kind-decl: indef-cap name /IS indef-low /KIND /OF name /DOT

has-decl: indef-cap name /HAS prop-spec (/AND prop-spec)* /DOT
@prop-name: WORD | TYPE | DESCRIPTION | BACKDROP
prop-spec: indef-low REQUIRED? TYPE /CALLED prop-name

relation-decl: name /RELATES cardinality name /TO cardinality name /DOT
cardinality: ONE | VARIOUS

room-decl: ref-name /IS indef-low /ROOM (/AT STRING)? /DOT

room-exit-decl: ref-name /IS CARDINAL /OF ref-name /DOT
              | CARDINAL /OF ref-name /IS ref-name /DOT

prop-assign-stmt: the-article prop-key /OF ref-name /IS literal /DOT
prop-key: DESCRIPTION | BACKDROP | TYPE | WORD

hotspot-stmt: the-article /HOTSPOT /OF ref-name /IS /AT NUMBER /COMMA NUMBER /SIZE NUMBER /BY NUMBER /DOT

thing-decl: ref-name /IS indef-low name (/IN ref-name)? thing-props? /DOT
@thing-props: /WITH prop-init (/AND prop-init)*
prop-init: prop-init-key /IS? literal
@prop-init-key: DESCRIPTION | BACKDROP | TYPE | WORD

player-start-room: the-article /PLAYER /STARTS /IN ref-name /DOT
player-start-flag: the-article /PLAYER /STARTS NOT? WORD /DOT

rule-stmt: phase-head rule-action (/WHEN cond-expr)? /COLON effect-list /DOT

phase-head: BEFORE
          | CHECK
          | INSTEAD /OF?
          | CARRY OUT
          | REPORT

rule-action: WORD CARDINAL
           | WORD /TO ref-name
           | WORD indef-low name indirect-target?
           | WORD ref-name indirect-target?
           | WORD
@indirect-target: (/ON | /TO | /WITH) ref-name

cond-expr: cond-atom (/AND cond-atom)*
cond-atom: /THE? /PLAYER /IS NOT? (WORD | CARRYING ref-name | IN ref-name)

effect-list: effect (/AND effect)*
@effect: refuse-effect
       | say-effect
       | set-effect
       | create-effect
       | delete-effect

refuse-effect: /REFUSE NUMBER? /WITH STRING
say-effect: /SAY STRING
set-effect: /SET WORD /TO literal
create-effect: /CREATE indef-low name (/ON name)?
delete-effect: /DELETE /TARGET
