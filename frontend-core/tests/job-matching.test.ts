import { describe, expect, it } from 'vitest';
import { filterDiscoveredJobsForTargetRole } from '@/lib/discovered-jobs';
import { canonicalSkill, inferEmploymentType, matchesJobProfile } from '@/lib/job-matching';
import type { DiscoveredJob, JobPosting } from '@/types';

const publishedFrontendInternship: JobPosting = {
  id: 'job-1',
  title: 'Frontend Engineer Intern',
  company: 'Hireable',
  location: 'Remote',
  employmentType: 'internship',
  description: 'Build accessible web interfaces.',
  requiredSkills: ['React', 'TypeScript'],
  status: 'published',
  createdAt: '2026-10-20T00:00:00.000Z',
  updatedAt: '2026-10-20T00:00:00.000Z',
};

const techDocsJob: JobPosting = {
  id: 'J08',
  title: 'Technical Documentation Specialist',
  company: 'CloudDocs Inc',
  location: 'Remote',
  employmentType: 'full_time',
  description: 'Write clear API guides and documentation for cloud developers using Git.',
  requiredSkills: ['Documentation', 'Git', 'Markdown'],
  status: 'published',
  createdAt: '2026-10-20T00:00:00.000Z',
  updatedAt: '2026-10-20T00:00:00.000Z',
};

describe('job profile matching', () => {
  it('maps an explicit target-role employment preference', () => {
    expect(inferEmploymentType('Frontend Engineering Internship')).toBe('internship');
    expect(inferEmploymentType('Full-Stack Software Engineer')).toBeNull();
  });

  it('requires published status, role alignment, skill overlap, and employment alignment', () => {
    const profile = { targetRole: 'Frontend Engineering Internship', skills: ['React'] };
    expect(matchesJobProfile(publishedFrontendInternship, profile)).toBe(true);
    expect(matchesJobProfile({ ...publishedFrontendInternship, status: 'unpublished' }, profile)).toBe(false);
    expect(matchesJobProfile({ ...publishedFrontendInternship, employmentType: 'full_time' }, profile)).toBe(false);
    expect(matchesJobProfile({ ...publishedFrontendInternship, title: 'Backend Engineer', description: 'Python APIs', requiredSkills: ['Python'] }, profile)).toBe(false);
  });

  it('rejects cross-domain false positives for J08 Tech Docs across Biology and Developer profiles', () => {
    expect(matchesJobProfile(techDocsJob, {
      targetRole: 'Biology Research Assistant',
      skills: ['Lab Documentation', 'PCR'],
    })).toBe(false);

    expect(matchesJobProfile(techDocsJob, {
      targetRole: 'Lab Documentation Specialist',
      skills: ['Lab Documentation'],
    })).toBe(false);

    expect(matchesJobProfile(techDocsJob, {
      targetRole: 'Cloud Developer',
      skills: ['Git', 'AWS'],
    })).toBe(false);

    expect(matchesJobProfile(techDocsJob, {
      targetRole: 'Software Developer',
      skills: ['Git', 'TypeScript'],
    })).toBe(false);

    expect(matchesJobProfile(techDocsJob, {
      targetRole: 'Technical Writer',
      skills: ['Documentation', 'Markdown'],
    })).toBe(true);

    const discoveredTechDocs: DiscoveredJob = {
      id: 'J08',
      title: techDocsJob.title,
      company: techDocsJob.company,
      location: techDocsJob.location,
      url: 'https://example.com/jobs/J08',
      source: 'greenhouse',
      description: techDocsJob.description,
      required_skills: techDocsJob.requiredSkills,
      matched_skills: [],
      relevance_score: 80,
      match_reason: '',
      is_remote: true,
      job_type: 'full_time',
      employment_type: 'full_time',
      publication_status: 'published',
      is_msot_post: false,
      posted_at: '2026-10-20T00:00:00.000Z',
    };

    expect(filterDiscoveredJobsForTargetRole([discoveredTechDocs], 'Cloud Developer')).toEqual([]);
    expect(filterDiscoveredJobsForTargetRole([discoveredTechDocs], 'Biology Research Assistant')).toEqual([]);
    expect(filterDiscoveredJobsForTargetRole([discoveredTechDocs], 'Technical Writer')).toHaveLength(1);
  });

  it('normalizes canonical JS suffixes without loose substring matches', () => {
    expect(canonicalSkill('React.js')).toBe(canonicalSkill('React'));
    expect(canonicalSkill('Java')).not.toBe(canonicalSkill('JavaScript'));
    expect(canonicalSkill('Git')).not.toBe(canonicalSkill('GitHub'));
    expect(canonicalSkill('Lab Documentation')).not.toBe(canonicalSkill('Documentation'));
  });
});
