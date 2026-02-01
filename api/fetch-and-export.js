const axios = require('axios');
const cheerio = require('cheerio');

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

    if (!totalAvailable && jobs.length > 0) {
        totalAvailable = jobs.length;
    }

    return { jobs, totalAvailable, page };
}

// Fetch detailed job information
async function fetchJobDetails(jobId) {
    const url = `https://www.jobbank.gc.ca/jobsearch/jobposting/${jobId}`;

    const response = await axios.get(url, {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-CA,en;q=0.9'
        }
    });

    const $ = cheerio.load(response.data);

    const title = $('span.noctitle').first().text().trim()
        || $('meta[property="og:title"]').attr('content')?.replace(' - Job Bank', '').trim() || '';

    let companyRaw = $('span.business').first().text().trim() || $('.business').first().text().trim() || '';
    const companyLines = companyRaw.split('\n')
        .map(line => line.trim())
        .filter(line => line && !line.toLowerCase().includes('employer details'));
    const company = companyLines.length > 0 ? companyLines[companyLines.length - 1] : '';

    const city = $('span[property="addressLocality"]').first().text().trim();
    const provinceCode = $('span[property="addressRegion"]').first().text().trim();
    const province = provinceCodeMap[provinceCode] || provinceCode;
    const postalCode = $('span[property="postalCode"]').first().text().trim();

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

    let hoursPerWeek = '';
    const workHoursText = $('span[property="workHours"]').text().trim();
    const hoursMatch = workHoursText.match(/(\d+)\s*(?:to\s*(\d+))?\s*hours/i);
    if (hoursMatch) {
        hoursPerWeek = hoursMatch[2] ? `${hoursMatch[1]}-${hoursMatch[2]}` : hoursMatch[1];
    }

    const employmentType = $('span[property="employmentType"]').text().replace(/\s+/g, ' ').trim();
    const nocTitle = $('span.noc-title').text().trim();
    const nocCodeRaw = $('span.noc-no').text().trim();
    const nocCodeMatch = nocCodeRaw.match(/(\d+)/);
    const nocCode = nocCodeMatch ? nocCodeMatch[1] : '';

    const vacanciesText = $('li:contains("vacanc")').text().trim();
    const vacanciesMatch = vacanciesText.match(/(\d+)\s*vacanc/i);
    const vacancies = vacanciesMatch ? vacanciesMatch[1] : '';

    const expiryDate = $('p[property="validThrough"]').text().trim();
    const languages = $('h4:contains("Languages")').next('p').text().trim();

    const education = [];
    $('h4:contains("Education")').next('ul').find('li span').each((i, el) => {
        education.push($(el).text().trim());
    });

    const experience = $('h4:contains("Experience")').next('p').text().trim()
        || $('p[property="experienceRequirements"]').text().trim();

    let workSetting = '';
    const workSettingItems = [];
    $('h4:contains("Work setting")').next('ul').find('li span').each((i, el) => {
        workSettingItems.push($(el).text().trim());
    });
    if (workSettingItems.length > 0) {
        workSetting = workSettingItems.join('; ');
    }
    const onSiteText = $('h4:contains("On site")').parent().text();
    if (onSiteText.includes('Work must be completed at the physical location')) {
        workSetting = workSetting ? workSetting + '; On-site only' : 'On-site only';
    }

    const tasks = [];
    $('h4:contains("Tasks")').next('ul').find('li span').each((i, el) => {
        tasks.push($(el).text().trim());
    });

    const responsibilities = [];
    $('h4:contains("Responsibilities")').next('ul').find('li span').each((i, el) => {
        responsibilities.push($(el).text().trim());
    });
    $('h3:contains("Responsibilities")').next('ul').find('li span').each((i, el) => {
        responsibilities.push($(el).text().trim());
    });

    const certificates = [];
    $('h4:contains("Certificates"), h4:contains("licences")').next('ul').find('li span').each((i, el) => {
        certificates.push($(el).text().trim());
    });

    const personalSuitability = [];
    $('h4:contains("Personal suitability")').next('ul').find('li span').each((i, el) => {
        personalSuitability.push($(el).text().trim());
    });

    const computerSkills = [];
    $('h4:contains("Computer"), h4:contains("technology knowledge")').next('ul').find('li span').each((i, el) => {
        computerSkills.push($(el).text().trim());
    });

    const specialization = [];
    $('h4:contains("Area of specialization"), h4:contains("Specialization")').next('ul').find('li span').each((i, el) => {
        specialization.push($(el).text().trim());
    });

    const securityRequirements = [];
    $('h4:contains("Security and safety")').next('ul').find('li span').each((i, el) => {
        securityRequirements.push($(el).text().trim());
    });

    const transportation = [];
    $('h4:contains("Transportation"), h4:contains("travel")').next('ul').find('li span').each((i, el) => {
        transportation.push($(el).text().trim());
    });

    const workConditions = [];
    $('h4:contains("Work conditions"), h4:contains("physical capabilities")').next('ul').find('li span').each((i, el) => {
        workConditions.push($(el).text().trim());
    });

    const weightHandling = $('h4:contains("Weight handling")').next('ul').find('li span').first().text().trim();

    const healthBenefits = [];
    $('h4:contains("Health benefits")').next('ul').find('li span').each((i, el) => {
        healthBenefits.push($(el).text().trim());
    });

    const financialBenefits = [];
    $('h4:contains("Financial benefits")').next('ul').find('li span').each((i, el) => {
        financialBenefits.push($(el).text().trim());
    });

    const longTermBenefits = [];
    $('h4:contains("Long term benefits")').next('ul').find('li span').each((i, el) => {
        longTermBenefits.push($(el).text().trim());
    });

    const otherBenefits = [];
    $('h4:contains("Other benefits")').next('ul').find('li span').each((i, el) => {
        otherBenefits.push($(el).text().trim());
    });

    let eligibility = '';
    const jobAudience = $('.job-audience').text();
    if (jobAudience.includes('Canadian citizen')) {
        eligibility = 'Canadian citizens, permanent residents, or valid work permit holders';
    }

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
}

// Helper function to parse date string
function parseExpiryDate(dateStr) {
    if (!dateStr) return null;
    const date = new Date(dateStr);
    if (!isNaN(date.getTime())) return date;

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

module.exports = async (req, res) => {
    // Enable CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
        const { filters = {}, maxJobs = 25, page = 1, excludeJobIds = [] } = req.body;
        console.log('Fetching jobs with filters:', filters, 'page:', page);

        const result = await fetchJobList(filters, page);
        const { jobs: jobList, totalAvailable } = result;

        if (jobList.length === 0) {
            return res.json({ success: true, jobs: [], message: 'No jobs found', totalAvailable: 0, remaining: 0 });
        }

        const minExpiryDate = filters.advertisedUntil ? new Date(filters.advertisedUntil) : null;

        const newJobList = jobList.filter(job => !excludeJobIds.includes(job.jobId));
        const jobsToFetch = newJobList.slice(0, maxJobs * 2);
        const detailedJobs = [];

        for (let i = 0; i < jobsToFetch.length; i++) {
            if (detailedJobs.length >= maxJobs) break;

            const job = jobsToFetch[i];
            try {
                const details = await fetchJobDetails(job.jobId);
                if (details) {
                    if (minExpiryDate) {
                        const jobExpiry = parseExpiryDate(details.expiryDate);
                        if (!jobExpiry || jobExpiry < minExpiryDate) {
                            continue;
                        }
                    }
                    detailedJobs.push({
                        ...details,
                        position: details.position || job.title,
                        orgName: details.orgName || job.company
                    });
                }
            } catch (err) {
                console.error('Error fetching job', job.jobId, err.message);
            }

            await new Promise(resolve => setTimeout(resolve, 100));
        }

        const skipped = jobsToFetch.length - detailedJobs.length;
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
        console.error('Fetch error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
};
