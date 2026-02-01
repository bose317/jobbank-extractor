const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const XLSX = require('xlsx');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

// Province code mapping
const provinceCodeMap = {
    'AB': 'Alberta',
    'BC': 'British Columbia',
    'MB': 'Manitoba',
    'NB': 'New Brunswick',
    'NL': 'Newfoundland and Labrador',
    'NS': 'Nova Scotia',
    'NT': 'Northwest Territories',
    'NU': 'Nunavut',
    'ON': 'Ontario',
    'PE': 'Prince Edward Island',
    'QC': 'Quebec',
    'SK': 'Saskatchewan',
    'YT': 'Yukon'
};

// Build Job Bank search URL
function buildSearchUrl(filters) {
    let url = 'https://www.jobbank.gc.ca/jobsearch/jobsearch?';
    const params = [];

    if (filters.keywords) {
        params.push(`searchstring=${encodeURIComponent(filters.keywords)}`);
    }
    if (filters.location) {
        params.push(`locationstring=${encodeURIComponent(filters.location)}`);
    }
    if (filters.province) {
        params.push(`fprov=${filters.province}`);
    }

    params.push('sort=D');
    return url + params.join('&');
}

// Fetch job list from search results with pagination
async function fetchJobList(filters, page = 1) {
    let url = buildSearchUrl(filters);
    if (page > 1) {
        url += `&page=${page}`;
    }
    console.log('Fetching search results:', url);

    try {
        const response = await axios.get(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-CA,en;q=0.9'
            }
        });

        const $ = cheerio.load(response.data);
        const jobs = [];

        // Get total available jobs count
        let totalAvailable = 0;
        const resultsText = $('.results-statcount, .resultCount, .found strong, .wb-main-in h2').text();
        const totalMatch = resultsText.match(/(\d[\d,]*)\s*(?:jobs?|results?|positions?)/i);
        if (totalMatch) {
            totalAvailable = parseInt(totalMatch[1].replace(/,/g, ''));
        }
        // Fallback: check for "Showing X of Y" pattern
        if (!totalAvailable) {
            const showingMatch = $('body').text().match(/(?:of|from)\s+(\d[\d,]*)\s*(?:jobs?|results?|total)/i);
            if (showingMatch) {
                totalAvailable = parseInt(showingMatch[1].replace(/,/g, ''));
            }
        }

        $('article[id^="article-"]').each((i, elem) => {
            const $job = $(elem);
            const articleId = $job.attr('id');
            const jobId = articleId ? articleId.replace('article-', '') : null;
            const title = $job.find('span.noctitle').text().trim();
            const company = $job.find('li.business').text().trim();
            const locationText = $job.find('li.location').text().replace('Location', '').trim();
            const salaryText = $job.find('li.salary').text().replace('Salary', '').trim();
            const date = $job.find('li.date').text().trim();
            const jobLink = $job.find('a.resultJobItem').attr('href');
            const jobUrl = jobLink ? `https://www.jobbank.gc.ca${jobLink.split(';')[0]}` : null;

            if (title && jobId) {
                jobs.push({ jobId, title, company, location: locationText, salary: salaryText, date, jobUrl });
            }
        });

        // If we couldn't find total, estimate from job count
        if (!totalAvailable && jobs.length > 0) {
            totalAvailable = jobs.length;
        }

        console.log(`Found ${jobs.length} jobs on page ${page}, total available: ${totalAvailable}`);
        return { jobs, totalAvailable, page };
    } catch (error) {
        console.error('Error fetching job list:', error.message);
        throw error;
    }
}

// Helper function to extract list items
function extractListItems($, selector) {
    const items = [];
    $(selector).each((i, el) => {
        const text = $(el).text().trim();
        if (text) items.push(text);
    });
    return items.join('; ');
}

// Fetch detailed job information with all fields separated
async function fetchJobDetails(jobId) {
    const url = `https://www.jobbank.gc.ca/jobsearch/jobposting/${jobId}`;
    console.log('Fetching job details:', url);

    try {
        const response = await axios.get(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-CA,en;q=0.9'
            }
        });

        const $ = cheerio.load(response.data);

        // Basic info
        const title = $('span.noctitle').first().text().trim()
            || $('meta[property="og:title"]').attr('content')?.replace(' - Job Bank', '').trim() || '';

        // Company name - clean up extra text and get last meaningful line
        let companyRaw = $('span.business').first().text().trim() || $('.business').first().text().trim() || '';
        // Split by newlines, filter empty lines and "Employer details", take last line
        const companyLines = companyRaw.split('\n')
            .map(line => line.trim())
            .filter(line => line && !line.toLowerCase().includes('employer details'));
        const company = companyLines.length > 0 ? companyLines[companyLines.length - 1] : '';

        // Location
        const city = $('span[property="addressLocality"]').first().text().trim();
        const provinceCode = $('span[property="addressRegion"]').first().text().trim();
        const province = provinceCodeMap[provinceCode] || provinceCode;
        const postalCode = $('span[property="postalCode"]').first().text().trim();

        // Salary
        const salarySection = $('span[property="baseSalary"]');
        let salaryAmount = salarySection.find('span[property="minValue"]').text().trim();
        const maxSalary = salarySection.find('span[property="maxValue"]').text().trim();
        if (maxSalary && maxSalary !== salaryAmount) {
            salaryAmount = `${salaryAmount} - ${maxSalary}`;
        }

        let salaryFreq = 'hourly';
        const salaryText = salarySection.text().toLowerCase();
        if (salaryText.includes('annual') || salaryText.includes('year')) salaryFreq = 'annually';
        else if (salaryText.includes('month')) salaryFreq = 'monthly';
        else if (salaryText.includes('week')) salaryFreq = 'weekly';

        // Hours per week
        let hoursPerWeek = '';
        const workHoursText = $('span[property="workHours"]').text().trim();
        const hoursMatch = workHoursText.match(/(\d+)\s*(?:to\s*(\d+))?\s*hours/i);
        if (hoursMatch) {
            hoursPerWeek = hoursMatch[2] ? `${hoursMatch[1]}-${hoursMatch[2]}` : hoursMatch[1];
        }

        // Employment type
        const employmentType = $('span[property="employmentType"]').text().replace(/\s+/g, ' ').trim();

        // Industry/NOC
        const nocTitle = $('span.noc-title').text().trim();
        // Extract only the number from NOC code (e.g., "NOC 42201" -> "42201")
        const nocCodeRaw = $('span.noc-no').text().trim();
        const nocCodeMatch = nocCodeRaw.match(/(\d+)/);
        const nocCode = nocCodeMatch ? nocCodeMatch[1] : '';

        // Vacancies
        const vacanciesText = $('li:contains("vacanc")').text().trim();
        const vacanciesMatch = vacanciesText.match(/(\d+)\s*vacanc/i);
        const vacancies = vacanciesMatch ? vacanciesMatch[1] : '';

        // Posted date & expiry
        const expiryDate = $('p[property="validThrough"]').text().trim();

        // ===== Job Details Fields =====

        // Languages
        const languages = $('h4:contains("Languages")').next('p').text().trim();

        // Education
        const education = [];
        $('h4:contains("Education")').next('ul').find('li span').each((i, el) => {
            education.push($(el).text().trim());
        });

        // Experience
        const experience = $('h4:contains("Experience")').next('p').text().trim()
            || $('p[property="experienceRequirements"]').text().trim();

        // Work setting / On site / Remote
        let workSetting = '';
        const workSettingItems = [];
        $('h4:contains("Work setting")').next('ul').find('li span').each((i, el) => {
            workSettingItems.push($(el).text().trim());
        });
        if (workSettingItems.length > 0) {
            workSetting = workSettingItems.join('; ');
        }
        // Check for on-site/remote info
        const onSiteText = $('h4:contains("On site")').parent().text();
        if (onSiteText.includes('Work must be completed at the physical location')) {
            workSetting = workSetting ? workSetting + '; On-site only' : 'On-site only';
        }

        // Tasks
        const tasks = [];
        $('h4:contains("Tasks")').next('ul').find('li span').each((i, el) => {
            tasks.push($(el).text().trim());
        });

        // Responsibilities
        const responsibilities = [];
        $('h4:contains("Responsibilities")').next('ul').find('li span').each((i, el) => {
            responsibilities.push($(el).text().trim());
        });
        $('h3:contains("Responsibilities")').next('ul').find('li span').each((i, el) => {
            responsibilities.push($(el).text().trim());
        });

        // Credentials - Certificates, licences
        const certificates = [];
        $('h4:contains("Certificates"), h4:contains("licences")').next('ul').find('li span').each((i, el) => {
            certificates.push($(el).text().trim());
        });

        // Personal suitability / Soft skills
        const personalSuitability = [];
        $('h4:contains("Personal suitability")').next('ul').find('li span').each((i, el) => {
            personalSuitability.push($(el).text().trim());
        });

        // Computer and technology knowledge
        const computerSkills = [];
        $('h4:contains("Computer"), h4:contains("technology knowledge")').next('ul').find('li span').each((i, el) => {
            computerSkills.push($(el).text().trim());
        });

        // Area of specialization
        const specialization = [];
        $('h4:contains("Area of specialization"), h4:contains("Specialization")').next('ul').find('li span').each((i, el) => {
            specialization.push($(el).text().trim());
        });

        // Security and safety
        const securityRequirements = [];
        $('h4:contains("Security and safety")').next('ul').find('li span').each((i, el) => {
            securityRequirements.push($(el).text().trim());
        });

        // Transportation/travel
        const transportation = [];
        $('h4:contains("Transportation"), h4:contains("travel")').next('ul').find('li span').each((i, el) => {
            transportation.push($(el).text().trim());
        });

        // Work conditions
        const workConditions = [];
        $('h4:contains("Work conditions"), h4:contains("physical capabilities")').next('ul').find('li span').each((i, el) => {
            workConditions.push($(el).text().trim());
        });

        // Weight handling
        const weightHandling = $('h4:contains("Weight handling")').next('ul').find('li span').first().text().trim();

        // Benefits - Health
        const healthBenefits = [];
        $('h4:contains("Health benefits")').next('ul').find('li span').each((i, el) => {
            healthBenefits.push($(el).text().trim());
        });

        // Benefits - Financial
        const financialBenefits = [];
        $('h4:contains("Financial benefits")').next('ul').find('li span').each((i, el) => {
            financialBenefits.push($(el).text().trim());
        });

        // Benefits - Long term
        const longTermBenefits = [];
        $('h4:contains("Long term benefits")').next('ul').find('li span').each((i, el) => {
            longTermBenefits.push($(el).text().trim());
        });

        // Benefits - Other
        const otherBenefits = [];
        $('h4:contains("Other benefits")').next('ul').find('li span').each((i, el) => {
            otherBenefits.push($(el).text().trim());
        });

        // Who can apply
        let eligibility = '';
        const jobAudience = $('.job-audience').text();
        if (jobAudience.includes('Canadian citizen')) {
            eligibility = 'Canadian citizens, permanent residents, or valid work permit holders';
        }

        // Employer website
        let website = '';
        $('a[href^="http"]').each((i, el) => {
            const href = $(el).attr('href');
            if (href && !href.includes('jobbank.gc.ca') && !href.includes('canada.ca')
                && !href.includes('google') && !href.includes('adobe') && !href.includes('itunes')
                && !href.includes('play.google')) {
                website = href;
                return false;
            }
        });

        return {
            jobId,
            position: title,
            orgName: company,
            division: company,
            jobCity: city,
            jobProvince: province,
            postalCode,
            salaryAmount,
            salaryFreq,
            hoursPerWeek,
            employmentType,
            nocTitle,
            nocCode,
            vacancies,
            expiryDate,
            // Job details fields
            languages,
            education: education.join('; '),
            experience,
            workSetting,
            tasks: tasks.join('; '),
            responsibilities: responsibilities.join('; '),
            certificates: certificates.join('; '),
            personalSuitability: personalSuitability.join('; '),
            computerSkills: computerSkills.join('; '),
            specialization: specialization.join('; '),
            securityRequirements: securityRequirements.join('; '),
            transportation: transportation.join('; '),
            workConditions: workConditions.join('; '),
            weightHandling,
            healthBenefits: healthBenefits.join('; '),
            financialBenefits: financialBenefits.join('; '),
            longTermBenefits: longTermBenefits.join('; '),
            otherBenefits: otherBenefits.join('; '),
            eligibility,
            orgWebsite: website,
            termPosting: '',
            salaryNotAvailable: salaryAmount ? 'no' : 'yes'
        };
    } catch (error) {
        console.error('Error fetching job details for', jobId, ':', error.message);
        return null;
    }
}

// Helper function to parse date string to Date object
function parseExpiryDate(dateStr) {
    if (!dateStr) return null;
    // Format: "2026-02-20" or "February 20, 2026"
    const date = new Date(dateStr);
    if (!isNaN(date.getTime())) return date;

    // Try parsing "Month Day, Year" format
    const match = dateStr.match(/(\w+)\s+(\d+),?\s+(\d{4})/);
    if (match) {
        const months = ['january', 'february', 'march', 'april', 'may', 'june',
                        'july', 'august', 'september', 'october', 'november', 'december'];
        const monthIndex = months.indexOf(match[1].toLowerCase());
        if (monthIndex !== -1) {
            return new Date(parseInt(match[3]), monthIndex, parseInt(match[2]));
        }
    }
    return null;
}

// API endpoint to fetch all job details
app.post('/api/fetch-and-export', async (req, res) => {
    try {
        const { filters, maxJobs = 25, page = 1, excludeJobIds = [] } = req.body;
        console.log('Fetching jobs with filters:', filters, 'page:', page);

        const result = await fetchJobList(filters, page);
        const { jobs: jobList, totalAvailable } = result;
        console.log(`Found ${jobList.length} jobs on page ${page}, total available: ${totalAvailable}`);

        if (jobList.length === 0) {
            return res.json({ success: true, jobs: [], message: 'No jobs found', totalAvailable: 0, remaining: 0 });
        }

        // Parse advertisedUntil filter date
        const minExpiryDate = filters.advertisedUntil ? new Date(filters.advertisedUntil) : null;
        if (minExpiryDate) {
            console.log(`Filtering jobs with expiry date >= ${minExpiryDate.toISOString().split('T')[0]}`);
        }

        // Filter out already loaded job IDs
        const newJobList = jobList.filter(job => !excludeJobIds.includes(job.jobId));
        const jobsToFetch = newJobList.slice(0, maxJobs * 2); // Fetch more to account for filtering
        const detailedJobs = [];

        for (let i = 0; i < jobsToFetch.length; i++) {
            // Stop if we have enough jobs after filtering
            if (detailedJobs.length >= maxJobs) break;

            const job = jobsToFetch[i];
            console.log(`Fetching details ${i + 1}/${jobsToFetch.length}: ${job.title}`);

            const details = await fetchJobDetails(job.jobId);
            if (details) {
                // Apply advertisedUntil filter
                if (minExpiryDate) {
                    const jobExpiry = parseExpiryDate(details.expiryDate);
                    if (!jobExpiry || jobExpiry < minExpiryDate) {
                        console.log(`  Skipped: expires ${details.expiryDate || 'unknown'}`);
                        continue;
                    }
                }

                detailedJobs.push({
                    ...details,
                    position: details.position || job.title,
                    orgName: details.orgName || job.company
                });
            }

            await new Promise(resolve => setTimeout(resolve, 200));
        }

        const skipped = jobsToFetch.length - detailedJobs.length;
        console.log(`Successfully fetched ${detailedJobs.length} job details (${skipped} filtered)`);
        res.json({
            success: true,
            jobs: detailedJobs,
            count: detailedJobs.length,
            processed: jobsToFetch.length,
            skipped: skipped,
            totalAvailable: totalAvailable,
            currentPage: page
        });

    } catch (error) {
        console.error('Fetch and export error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

const PORT = 3000;
app.listen(PORT, () => {
    console.log(`Job Bank Sourcing Tool running at http://localhost:${PORT}`);
});
