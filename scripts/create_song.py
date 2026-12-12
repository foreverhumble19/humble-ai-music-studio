
mode_instructions = (
    """
    This is an INSTRUMENTAL-ONLY project.
    Do not write lyrics.
    Do not include singing, vocals, backing vocals,
    spoken words, or vocal samples.
    Create a detailed instrumental composition plan.
    Include melody, chords, bass, drums, instruments,
    transitions, arrangement, and production details.
    The music-generation prompt must explicitly request
    instrumental music with no vocals.
    """
    if VOCAL == "Instrumental"
    else
    """
    This is a VOCAL SONG project.
    Write complete original English lyrics with appropriate
    song sections, and include vocal direction and harmonies.
    """
)

prompt = f"""
You are the professional production team of Humble Music Studio.

Create an original song production package.

Song title: {SONG_TITLE}
Genre: {GENRE}
Vocal arrangement: {VOCAL}
Target length: {DURATION}
Mood: {MOOD}
Additional instructions: {NOTES or "None"}

{mode_instructions}

Include:

1. SONG CONCEPT
Explain the story, theme, and emotion.

2. SONG CONTENT
For vocal songs, provide complete original lyrics.
For instrumental songs, provide a detailed arrangement plan instead.

3. COMPOSITION PLAN
Include BPM, key suggestion, melody, chords,
instruments, rhythm, and arrangement.

4. VOCAL DIRECTION
For vocal songs, describe voice type, delivery,
harmonies, and emotional performance.
For instrumental songs, state that there must be no vocals.

5. MUSIC GENERATION PROMPT
Write a detailed ready-to-use ACE-Step prompt.
Include genre, mood, instruments, tempo,
arrangement, and production quality.
Do not imitate real artists.

6. QUALITY CHECKLIST
List what to check when listening.

All lyrics and concepts must be original.
Return the complete package in readable Markdown.
"""
