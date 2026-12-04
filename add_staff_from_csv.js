const fs = require('fs');
const axios = require('axios');

const API_BASE_URL = 'https://inps-backend-iz15.onrender.com';

// Read CSV file
const csvPath = 'C:\\Users\\DELL\\OneDrive\\Desktop\\staff_registration_data.csv';
const csvContent = fs.readFileSync(csvPath, 'utf-8');

// Simple CSV parser that handles quoted fields
function parseCSV(csvContent) {
  const lines = csvContent.split('\n').filter(line => line.trim());
  const headers = parseLine(lines[0]);
  const records = [];

  function parseLine(line) {
    const result = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      const nextChar = line[i + 1];

      if (char === '"') {
        if (inQuotes && nextChar === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === ',' && !inQuotes) {
        result.push(current.trim());
        current = '';
      } else {
        current += char;
      }
    }
    result.push(current.trim());
    return result;
  }

  for (let i = 1; i < lines.length; i++) {
    const values = parseLine(lines[i]);
    const record = {};
    headers.forEach((header, index) => {
      record[header] = values[index] || '';
    });
    records.push(record);
  }

  return records;
}

const records = parseCSV(csvContent);

console.log(`Found ${records.length} staff records`);

// Login to get token
async function login() {
  try {
    const response = await axios.post(`${API_BASE_URL}/api/staff/login`, {
      email: 'echika911@gmail.com',
      password: '08152622017'
    });
    
    const token = response.data.token;
    console.log('Login successful');
    return token;
  } catch (error) {
    console.error('Login failed:', error.response?.data || error.message);
    throw error;
  }
}

// Map CSV data to API format
function mapStaffData(record) {
  // Parse dates
  const parseDate = (dateStr) => {
    if (!dateStr) return undefined;
    try {
      // Handle various date formats
      const date = new Date(dateStr);
      return date.toISOString().split('T')[0]; // YYYY-MM-DD format
    } catch (e) {
      return undefined;
    }
  };

  // Map role - convert "Teacher" to "TEACHER", "Supervisor" to "SUPERVISOR", etc.
  const mapRole = (role) => {
    const roleMap = {
      'Teacher': 'TEACHER',
      'Supervisor': 'SUPERVISOR',
      'Cleaners': 'CLEANER',
      'Janitor': 'CLEANER',
      'Others': 'OTHER',
      'Head Teacher': 'HEAD_TEACHER',
    };
    return roleMap[role] || role.toUpperCase();
  };

  // Map gender
  const mapGender = (gender) => {
    const genderMap = {
      'Male': 'MALE',
      'Female': 'FEMALE',
    };
    return genderMap[gender] || gender.toUpperCase();
  };

  // Map marital status
  const mapMaritalStatus = (status) => {
    const statusMap = {
      'Single': 'SINGLE',
      'Married': 'MARRIED',
      'About to Marry': 'SINGLE', // Map to SINGLE for now
    };
    return statusMap[status] || status.toUpperCase();
  };

  // Parse phone numbers (handle multiple numbers)
  const parsePhone = (phoneStr) => {
    if (!phoneStr) return '';
    // Take first phone number if multiple
    return phoneStr.split('/')[0].trim();
  };

  return {
    firstName: record['First Name'] || '',
    middleName: record['Middle Name'] || '',
    lastName: record['Last Name'] || '',
    email: record['Email Address'] || '',
    phone: parsePhone(record['Phone Number']) || '',
    gender: mapGender(record['Gender']) || undefined,
    dateOfBirth: parseDate(record['Date of Birth']) || undefined,
    maritalStatus: mapMaritalStatus(record['Marital Status']) || undefined,
    nationality: record['Nationality'] || 'Nigeria',
    address: record['Residential Address'] || '',
    state: record['State of Origin'] || '',
    lga: record['LGA'] || '',
    religion: record['Religion'] || '',
    role: mapRole(record['Staff Role']) || 'TEACHER',
    dateOfEmployment: parseDate(record['Date of Employment']) || undefined,
    nextOfKinName: record['Next of Kin Full Name'] || '',
    nextOfKinPhone: parsePhone(record['Next of Kin Phone Number']) || '',
    nextOfKinRelationship: record['Next of Kin Relationship'] || '',
    nextOfKinAddress: record['Next of Kin Address'] || '',
  };
}

// Create staff account
async function createStaff(token, staffData) {
  try {
    const response = await axios.post(`${API_BASE_URL}/api/admin/staff`, staffData, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    });
    
    console.log(`✅ Created: ${staffData.firstName} ${staffData.lastName} (${staffData.email})`);
    return response.data;
  } catch (error) {
    console.error(`❌ Failed to create ${staffData.firstName} ${staffData.lastName}:`, error.response?.data?.message || error.message);
    return null;
  }
}

// Main execution
async function main() {
  try {
    const token = await login();
    
    let successCount = 0;
    let failCount = 0;
    
    for (const record of records) {
      const staffData = mapStaffData(record);
      const result = await createStaff(token, staffData);
      
      if (result) {
        successCount++;
      } else {
        failCount++;
      }
      
      // Small delay to avoid overwhelming the server
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    
    console.log('\n' + '='.repeat(50));
    console.log(`Summary: ${successCount} created, ${failCount} failed`);
    console.log('='.repeat(50));
  } catch (error) {
    console.error('Script failed:', error);
  }
}

main();
