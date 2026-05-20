# GitHub Deployment Guide

## Pre-deployment Checklist

- [ ] Review `.gitignore` for sensitive files
- [ ] Verify `secrets/` directory only contains `.gitkeep`
- [ ] Remove all `*.bak` and backup files
- [ ] Clean up test files or move to appropriate location
- [ ] Update README.md with GitHub URLs if needed
- [ ] Review CONTRIBUTING.md
- [ ] Ensure LICENSE file is present
- [ ] Check all documentation links are valid

## Deployment Commands

### 1. Clean up project
```bash
# Remove backup files
rm -f config/ai-agent.yaml.bak.*
rm -f .env.bak.*

# Remove temporary directories (keep if needed for development)
rm -rf tmp/
rm -rf tmp_clone/

# Remove test log files
rm -f *.log
rm -f *_errors.log
rm -f *_messages.log
```

### 2. Initialize/Update Git repository
```bash
cd /Users/thefuckingdrugdilla/Desktop/AVA-AI-Voice-Agent-for-Asterisk

# If repo doesn't exist, initialize it
git init

# Add all tracked files
git add -A

# Verify what will be committed (review before pushing)
git status
```

### 3. Configure Git (first time only)
```bash
git config user.name "Your Name"
git config user.email "your.email@example.com"

# Optional: Set for all repos
git config --global user.name "Your Name"
git config --global user.email "your.email@example.com"
```

### 4. Create initial commit
```bash
git commit -m "Initial commit: AVA - Asterisk AI Voice Agent

- AI-powered voice agent for Asterisk/FreePBX
- Modular pipeline architecture with multiple STT/LLM/TTS providers
- Docker Compose deployment ready
- Admin UI included
- Python 3.11+ required"
```

### 5. Add GitHub remote repository
```bash
# Replace 'YOUR_USERNAME' and 'REPO_NAME' with your actual values
git remote add origin https://github.com/YOUR_USERNAME/REPO_NAME.git

# Verify remote
git remote -v
```

### 6. Push to GitHub
```bash
# First push with branch tracking
git branch -M main
git push -u origin main

# Subsequent pushes
git push origin main
```

## Alternative: Using GitHub CLI (faster)
```bash
# Install GitHub CLI if not installed
brew install gh

# Login to GitHub (first time)
gh auth login

# Create repository on GitHub
gh repo create AVA-AI-Voice-Agent --public --source=. --remote=origin --push

# Or for private repo
gh repo create AVA-AI-Voice-Agent --private --source=. --remote=origin --push
```

## Complete Workflow (All-in-One)
```bash
cd /Users/thefuckingdrugdilla/Desktop/AVA-AI-Voice-Agent-for-Asterisk

# Clean up
rm -f config/ai-agent.yaml.bak.* .env.bak.* sipp_*.log uac_*.log

# Configure git
git config user.name "Your Name"
git config user.email "your.email@example.com"

# Initialize if needed
git init

# Add all files
git add -A

# Check status
git status

# Commit
git commit -m "Initial commit: AVA - Asterisk AI Voice Agent"

# Add remote (replace YOUR_USERNAME and REPO_NAME)
git remote add origin https://github.com/YOUR_USERNAME/AVA-AI-Voice-Agent.git

# Push
git branch -M main
git push -u origin main
```

## Protecting Sensitive Data

Ensure these are in `.gitignore`:
- ✅ `secrets/` directory (except `.gitkeep`)
- ✅ `.env` files
- ✅ `.env.bak.*` files
- ✅ `*.key`, `*.pem`, `*.crt` files
- ✅ Configuration backups

## Post-deployment Tasks

1. Add topics to GitHub (Settings → Topics):
   - asterisk
   - ai-voice-agent
   - freepbx
   - voice-ai
   - python

2. Enable GitHub Pages if needed (Settings → Pages)

3. Set up branch protection rules (Settings → Branches)

4. Configure GitHub Actions if using CI/CD

5. Add shields/badges to README

## Troubleshooting

### "fatal: not a git repository"
```bash
git init
```

### "remote origin already exists"
```bash
git remote remove origin
git remote add origin <new_url>
```

### "Large files detected"
```bash
# Install Git LFS if needed for large files
brew install git-lfs
git lfs install
```

### Wrong user committed
```bash
git config user.name "Your Name"
git config user.email "your.email@example.com"
git commit --amend --author="Your Name <your.email@example.com>"
```
